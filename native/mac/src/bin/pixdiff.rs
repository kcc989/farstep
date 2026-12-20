//! `pixdiff <web.png> <native.png> <diff.png>`: compares two screenshots of one screen.
//!
//! Prints the share of pixels whose largest channel difference is over 16 (of 255) and the
//! mean absolute difference, and writes a diff image: the web screenshot dimmed, with the
//! differing pixels in red. Used by `parity/run.sh`.

use std::fs::File;
use std::io::BufWriter;

fn read(path: &str) -> (u32, u32, Vec<u8>) {
    let decoder = png::Decoder::new(std::io::BufReader::new(File::open(path).expect("open png")));
    let mut reader = decoder.read_info().expect("png header");
    let mut buffer = vec![0; reader.output_buffer_size().expect("png size")];
    let info = reader.next_frame(&mut buffer).expect("png frame");
    let channels = info.color_type.samples();
    let rgba = buffer[..info.buffer_size()]
        .chunks(channels)
        .flat_map(|px| match channels {
            4 => [px[0], px[1], px[2], px[3]],
            3 => [px[0], px[1], px[2], 255],
            _ => [px[0], px[0], px[0], 255],
        })
        .collect();
    (info.width, info.height, rgba)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, web, native, out] = args.as_slice() else {
        eprintln!("usage: pixdiff <web.png> <native.png> <diff.png>");
        std::process::exit(2);
    };
    let (w, h, a) = read(web);
    let (w2, h2, b) = read(native);
    if (w, h) != (w2, h2) {
        eprintln!("sizes differ: {w}x{h} and {w2}x{h2}");
        std::process::exit(1);
    }
    let mut diff = Vec::with_capacity(a.len());
    let (mut over, mut total) = (0u64, 0u64);
    for (pa, pb) in a.chunks(4).zip(b.chunks(4)) {
        let delta = (0..3).map(|i| pa[i].abs_diff(pb[i])).max().unwrap_or(0);
        total += (0..3).map(|i| u64::from(pa[i].abs_diff(pb[i]))).sum::<u64>();
        if delta > 16 {
            over += 1;
            diff.extend_from_slice(&[230, 40, 40, 255]);
        } else {
            diff.extend((0..3).map(|i| 128 + pa[i] / 2));
            diff.push(255);
        }
    }
    let pixels = u64::from(w) * u64::from(h);
    println!(
        "{:.2}% of pixels differ, mean difference {:.2}",
        100.0 * over as f64 / pixels as f64,
        total as f64 / (pixels * 3) as f64
    );
    let mut encoder = png::Encoder::new(BufWriter::new(File::create(out).expect("create diff")), w, h);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header().and_then(|mut writer| writer.write_image_data(&diff)).expect("write diff");
}
