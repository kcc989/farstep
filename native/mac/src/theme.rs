//! The web app's tokens as Rune values: one palette per mode, and the text styles its CSS sets.

use rune::Color;
use rune::tok::TextStyle;

use crate::generated::color::Rgba;

use crate::generated::tokens::{self, Palette};

/// The palette for the system appearance.
pub fn palette(dark: bool) -> Palette {
    if dark { tokens::DARK } else { tokens::LIGHT }
}

/// A Figtree style: `size` px, CSS line height in px, CSS weight.
pub const fn sans(size: f32, line_height: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight).lh(line_height)
}

/// A Geist Mono style.
pub const fn mono(size: f32, line_height: f32, weight: f32) -> TextStyle {
    TextStyle::new(size, weight).lh(line_height).mono()
}

/// The UI default: 14px / 1.5.
pub const UI: TextStyle = sans(14.0, 21.0, 400.0);
/// `--e1`, `--e2` and the other shadow tokens as Rune shadows.
pub fn shadows(layers: &[crate::generated::color::Shadow]) -> impl Iterator<Item = rune::Shadow> + '_ {
    layers.iter().map(|layer| layer.rune())
}

/// `top` at `alpha` over the opaque `under`, mixed in sRGB as a browser composites a group
/// with `opacity` (Rune fades each element on its own).
pub fn mix(top: Rgba, under: Rgba, alpha: f32) -> Color {
    let channel = |shift: u32| {
        let a = ((top.rgb >> shift) & 0xff) as f32;
        let b = ((under.rgb >> shift) & 0xff) as f32;
        ((a * alpha + b * (1.0 - alpha)).round() as u32) << shift
    };
    Color::srgb(channel(16) | channel(8) | channel(0))
}
