//! Voice input: records the microphone and gives the clip as a WAV file, which a
//! transcription model hears (`TranscribeSpeech`). The web app's `client/Voice.ts`.
//!
//! macOS asks for the microphone the first time a recording starts. Until the person
//! allows it, and when they refuse, the microphone gives silence.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};

/// What the transcription model needs for speech: 16 kHz, one channel.
const RATE: u32 = 16_000;

/// A recording stops by itself after this long: the clip stays under the server's size limit.
pub const LONGEST_SECONDS: u64 = 120;

/// Shorter than this is a slip of the finger, not speech.
const SHORTEST: Duration = Duration::from_millis(300);

/// How long the start waits for the microphone to open.
const OPEN_WAIT: Duration = Duration::from_secs(3);

struct Heard {
    /// The clip so far, at `RATE`.
    samples: Mutex<Vec<i16>>,
    /// How loud the newest piece was, 0 to 1, as the bits of an `f32`.
    level: AtomicU32,
}

/// Takes the device's samples (any rate, any channel count) down to `RATE` and one channel.
struct Downmix {
    channels: usize,
    /// Device frames for each frame kept.
    step: f64,
    /// How far into the current kept frame the device frames have come.
    at: f64,
    sum: f64,
    count: u32,
}

impl Downmix {
    fn new(channels: u16, rate: u32) -> Self {
        Self {
            channels: usize::from(channels.max(1)),
            step: f64::from(rate) / f64::from(RATE),
            at: 0.0,
            sum: 0.0,
            count: 0,
        }
    }

    /// Averages the channels of each frame, then the frames that fall in one kept frame.
    fn feed<T: Sample>(&mut self, data: &[T], out: &mut Vec<i16>) -> f32
    where
        f32: FromSample<T>,
    {
        let mut loud = 0.0_f64;
        let mut frames = 0_u32;
        for frame in data.chunks_exact(self.channels) {
            let value =
                frame.iter().map(|sample| f64::from(f32::from_sample(*sample))).sum::<f64>() / self.channels as f64;
            loud += value * value;
            frames += 1;
            self.sum += value;
            self.count += 1;
            self.at += 1.0;
            if self.at >= self.step {
                self.at -= self.step;
                let mean = (self.sum / f64::from(self.count)).clamp(-1.0, 1.0);
                out.push((mean * f64::from(i16::MAX)) as i16);
                self.sum = 0.0;
                self.count = 0;
            }
        }
        if frames == 0 {
            return 0.0;
        }
        // Speech sits near 0.05 to 0.2 RMS; the root spreads quiet speech over the meter.
        ((loud / f64::from(frames)).sqrt().sqrt() * 1.6).min(1.0) as f32
    }
}

/// A recording in progress. Dropping it stops the microphone.
pub struct Recording {
    heard: Arc<Heard>,
    started: Instant,
    /// Tells the thread that owns the microphone to let it go.
    stop: Sender<()>,
}

impl std::fmt::Debug for Recording {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Recording").field("seconds", &self.seconds()).finish()
    }
}

fn open<T>(
    device: &cpal::Device,
    config: cpal::SupportedStreamConfig,
    heard: Arc<Heard>,
) -> Result<cpal::Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let mut downmix = Downmix::new(config.channels(), config.sample_rate());
    device
        .build_input_stream(
            config.into(),
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                let Ok(mut samples) = heard.samples.lock() else { return };
                let level = downmix.feed(data, &mut samples);
                heard.level.store(level.to_bits(), Ordering::Relaxed);
            },
            // A lost device shows as a clip that stops; the person sees the meter go flat.
            |_| {},
            None,
        )
        .map_err(|error| format!("The microphone did not start: {error}"))
}

fn listen(heard: Arc<Heard>) -> Result<cpal::Stream, String> {
    let device = cpal::default_host().default_input_device().ok_or("No microphone found.")?;
    let config = device.default_input_config().map_err(|error| format!("The microphone did not start: {error}"))?;
    let stream = match config.sample_format() {
        SampleFormat::F32 => open::<f32>(&device, config, heard),
        SampleFormat::I16 => open::<i16>(&device, config, heard),
        SampleFormat::I32 => open::<i32>(&device, config, heard),
        SampleFormat::U16 => open::<u16>(&device, config, heard),
        other => Err(format!("The microphone's format is not supported: {other}")),
    }?;
    stream.play().map_err(|error| format!("The microphone did not start: {error}"))?;
    Ok(stream)
}

/// Starts to record from the default microphone.
pub fn start() -> Result<Recording, String> {
    let heard = Arc::new(Heard { samples: Mutex::new(Vec::new()), level: AtomicU32::new(0) });
    let (stop, stopped) = channel::<()>();
    let (opened, result) = channel::<Result<(), String>>();
    let for_thread = heard.clone();
    // The stream lives on its own thread: it cannot move between threads on every system.
    std::thread::spawn(move || match listen(for_thread) {
        Ok(stream) => {
            let _sent = opened.send(Ok(()));
            // Ends when the recording is dropped or finished.
            let _ended = stopped.recv();
            drop(stream);
        }
        Err(reason) => {
            let _sent = opened.send(Err(reason));
        }
    });
    match result.recv_timeout(OPEN_WAIT) {
        Ok(Ok(())) => Ok(Recording { heard, started: Instant::now(), stop }),
        Ok(Err(reason)) => Err(reason),
        Err(_) => Err("The microphone did not start.".into()),
    }
}

impl Recording {
    /// A recording with no microphone behind it, for the headless scene of the recording bar.
    pub fn silent() -> Self {
        let heard = Arc::new(Heard { samples: Mutex::new(Vec::new()), level: AtomicU32::new(0) });
        Self { heard, started: Instant::now(), stop: channel().0 }
    }

    /// How loud the microphone is now, 0 to 1.
    pub fn level(&self) -> f32 {
        f32::from_bits(self.heard.level.load(Ordering::Relaxed))
    }

    pub fn seconds(&self) -> u64 {
        self.started.elapsed().as_secs()
    }

    /// Stops and gives the clip as a WAV file. `Ok(None)` when it is too short to be speech.
    pub fn finish(self) -> Result<Option<Vec<u8>>, String> {
        let _stopped = self.stop.send(());
        let samples = self.heard.samples.lock().map(|samples| samples.clone()).unwrap_or_default();
        if self.started.elapsed() < SHORTEST || samples.is_empty() {
            return Ok(None);
        }
        if samples.iter().all(|sample| *sample == 0) {
            return Err(
                "The microphone gave silence. Allow Farstep in System Settings > Privacy & Security > Microphone."
                    .into(),
            );
        }
        Ok(Some(wav(&samples)))
    }
}

/// 16-bit PCM at `RATE`, one channel, as a WAV file.
pub fn wav(samples: &[i16]) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let mut file = Vec::with_capacity(44 + samples.len() * 2);
    file.extend_from_slice(b"RIFF");
    file.extend_from_slice(&(36 + data).to_le_bytes());
    file.extend_from_slice(b"WAVEfmt ");
    file.extend_from_slice(&16_u32.to_le_bytes());
    // PCM, one channel.
    file.extend_from_slice(&1_u16.to_le_bytes());
    file.extend_from_slice(&1_u16.to_le_bytes());
    file.extend_from_slice(&RATE.to_le_bytes());
    file.extend_from_slice(&(RATE * 2).to_le_bytes());
    file.extend_from_slice(&2_u16.to_le_bytes());
    file.extend_from_slice(&16_u16.to_le_bytes());
    file.extend_from_slice(b"data");
    file.extend_from_slice(&data.to_le_bytes());
    for sample in samples {
        file.extend_from_slice(&sample.to_le_bytes());
    }
    file
}

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding, the form `TranscribeSpeech` takes the clip in.
pub fn base64(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let group = u32::from(chunk[0]) << 16
            | u32::from(chunk.get(1).copied().unwrap_or(0)) << 8
            | u32::from(chunk.get(2).copied().unwrap_or(0));
        for place in 0..4 {
            if place <= chunk.len() {
                text.push(char::from(BASE64[(group >> (18 - 6 * place) & 63) as usize]));
            } else {
                text.push('=');
            }
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_pads_as_the_standard_says() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn stereo_at_48_khz_becomes_mono_at_16_khz() {
        let mut downmix = Downmix::new(2, 48_000);
        let mut out = Vec::new();
        // One second: left at half scale, right silent.
        let data: Vec<f32> = (0..48_000).flat_map(|_| [0.5_f32, 0.0]).collect();
        let level = downmix.feed(&data, &mut out);
        assert_eq!(out.len(), 16_000);
        assert!(out.iter().all(|sample| (*sample - i16::MAX / 4).abs() <= 1));
        assert!(level > 0.5);
    }

    #[test]
    fn a_wav_file_says_how_long_it_is() {
        let file = wav(&[0, 1, -1]);
        assert_eq!(file.len(), 50);
        assert_eq!(&file[40..44], &6_u32.to_le_bytes());
    }
}
