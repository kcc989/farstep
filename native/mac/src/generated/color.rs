//! Const-friendly color and shadow values for the generated tokens.

/// An sRGB color with straight alpha, as the CSS tokens write it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rgba {
    pub rgb: u32,
    pub alpha: f32,
}

impl Rgba {
    pub const fn hex(rgb: u32, alpha: f32) -> Self {
        Self { rgb, alpha }
    }

    /// The color for Rune (linear sRGB).
    pub fn c(self) -> rune::Color {
        rune::Color::srgb(self.rgb).alpha(self.alpha)
    }
}

/// One layer of a CSS `box-shadow` token.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Shadow {
    pub x: f32,
    pub y: f32,
    pub blur: f32,
    pub spread: f32,
    pub color: Rgba,
    pub inset: bool,
}

impl Shadow {
    pub fn rune(self) -> rune::Shadow {
        rune::Shadow {
            x: self.x,
            y: self.y,
            blur: self.blur,
            spread: self.spread,
            color: self.color.c(),
            inset: self.inset,
        }
    }
}
