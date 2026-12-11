//! Audio helpers. On the wire and on disk, audio is 16 kHz mono signed 16-bit little endian
//! (s16le). Inside the pipeline it is `f32` in -1..1.

use std::fs::File;
use std::io::{self, BufWriter};
use std::path::Path;

/// The only sample rate the pipeline accepts.
pub const SAMPLE_RATE: u32 = 16_000;

/// Samples per millisecond at [`SAMPLE_RATE`].
pub const SAMPLES_PER_MS: usize = 16;

/// The longest gap in a recording's audio that is filled with silence: 60 s. Audio that says it
/// starts later is put right after this much silence. The core and the helper both apply it, so
/// `audio.wav` holds what the helper decoded.
pub const MAX_GAP_SAMPLES: u64 = SAMPLE_RATE as u64 * 60;

/// Where a chunk of audio goes, given the next sample expected: `first_sample`, or at most
/// [`MAX_GAP_SAMPLES`] after `next` when it says it starts later than that.
pub fn place_chunk(next: u64, first_sample: u64) -> u64 {
    first_sample.min(next.saturating_add(MAX_GAP_SAMPLES))
}

/// One s16 sample as f32. Divides by 32768, so every i16 maps to exactly one f32. The live path
/// and replay use this same function, so both see the same numbers.
pub fn i16_to_f32(v: i16) -> f32 {
    f32::from(v) / 32768.0
}

/// One f32 sample as s16 (clamped). The exact inverse of [`i16_to_f32`].
pub fn f32_to_i16(v: f32) -> i16 {
    (v * 32768.0).round().clamp(-32768.0, 32767.0) as i16
}

/// s16le bytes to f32 samples. An odd last byte is ignored.
pub fn s16le_to_f32(bytes: &[u8]) -> Vec<f32> {
    bytes.as_chunks::<2>().0.iter().map(|b| i16_to_f32(i16::from_le_bytes(*b))).collect()
}

/// s16le bytes to i16 samples. An odd last byte is ignored.
pub fn s16le_to_i16(bytes: &[u8]) -> Vec<i16> {
    bytes.as_chunks::<2>().0.iter().map(|b| i16::from_le_bytes(*b)).collect()
}

/// f32 samples to s16le bytes.
pub fn f32_to_s16le(samples: &[f32]) -> Vec<u8> {
    samples.iter().flat_map(|&s| f32_to_i16(s).to_le_bytes()).collect()
}

/// Sample count to audio ms, rounded to the nearest ms.
pub fn samples_to_ms(n: usize) -> u64 {
    (n as u64 * 1000 + u64::from(SAMPLE_RATE) / 2) / u64::from(SAMPLE_RATE)
}

fn wav_err(e: hound::Error) -> io::Error {
    match e {
        hound::Error::IoError(e) => e,
        other => io::Error::other(other.to_string()),
    }
}

fn spec() -> hound::WavSpec {
    hound::WavSpec { channels: 1, sample_rate: SAMPLE_RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int }
}

/// Reads a WAV file as f32 at 16 kHz mono. A 16 kHz mono s16 file (what a bundle holds) is read
/// exactly. Other files (more channels, other rates, float) are mixed down and resampled
/// linearly: good enough for test files, never used on the live path.
pub fn read_wav(path: &Path) -> io::Result<Vec<f32>> {
    let mut r = hound::WavReader::open(path).map_err(wav_err)?;
    let s = r.spec();
    let raw: Vec<f32> = match (s.sample_format, s.bits_per_sample) {
        (hound::SampleFormat::Int, 16) => r.samples::<i16>().map(|v| v.map(i16_to_f32)).collect::<Result<_, _>>().map_err(wav_err)?,
        (hound::SampleFormat::Int, bits) => {
            let scale = (1i64 << (bits - 1)) as f32;
            r.samples::<i32>().map(|v| v.map(|v| v as f32 / scale)).collect::<Result<_, _>>().map_err(wav_err)?
        }
        (hound::SampleFormat::Float, _) => r.samples::<f32>().collect::<Result<_, _>>().map_err(wav_err)?,
    };
    let ch = usize::from(s.channels.max(1));
    let mono = if ch == 1 { raw } else { raw.chunks_exact(ch).map(|f| f.iter().sum::<f32>() / ch as f32).collect() };
    Ok(resample(&mono, s.sample_rate, SAMPLE_RATE))
}

/// Linear resampling, for test files only.
fn resample(x: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || x.is_empty() {
        return x.to_vec();
    }
    let ratio = f64::from(from) / f64::from(to);
    let n = (x.len() as f64 / ratio).floor() as usize;
    (0..n)
        .map(|i| {
            let p = i as f64 * ratio;
            let j = p as usize;
            let f = (p - j as f64) as f32;
            let a = x[j];
            let b = x.get(j + 1).copied().unwrap_or(a);
            a + (b - a) * f
        })
        .collect()
}

/// Writes f32 samples as a 16 kHz mono s16 WAV.
pub fn write_wav(path: &Path, samples: &[f32]) -> io::Result<()> {
    let mut w = WavAppender::create(path)?;
    w.append_f32(samples)?;
    w.finish()
}

/// Writes a WAV file piece by piece while a recording runs. Call [`WavAppender::finish`] at the
/// end: it writes the final length into the header.
pub struct WavAppender {
    w: hound::WavWriter<BufWriter<File>>,
    samples: u64,
}

impl WavAppender {
    pub fn create(path: &Path) -> io::Result<Self> {
        Ok(Self { w: hound::WavWriter::create(path, spec()).map_err(wav_err)?, samples: 0 })
    }

    pub fn append_i16(&mut self, samples: &[i16]) -> io::Result<()> {
        for &s in samples {
            self.w.write_sample(s).map_err(wav_err)?;
        }
        self.samples += samples.len() as u64;
        Ok(())
    }

    pub fn append_f32(&mut self, samples: &[f32]) -> io::Result<()> {
        for &s in samples {
            self.w.write_sample(f32_to_i16(s)).map_err(wav_err)?;
        }
        self.samples += samples.len() as u64;
        Ok(())
    }

    /// Samples written so far.
    pub fn samples(&self) -> u64 {
        self.samples
    }

    pub fn finish(self) -> io::Result<()> {
        self.w.finalize().map_err(wav_err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn s16le_round_trip() {
        let ints = [0i16, 1, -1, 12345, -32768, 32767];
        let bytes: Vec<u8> = ints.iter().flat_map(|v| v.to_le_bytes()).collect();
        assert_eq!(s16le_to_i16(&bytes), ints);
        let f = s16le_to_f32(&bytes);
        assert_eq!(f[4], -1.0);
        for v in ints {
            assert_eq!(f32_to_i16(i16_to_f32(v)), v);
        }
        assert_eq!(f32_to_i16(1.0), 32767);
        // Odd trailing byte is ignored.
        assert_eq!(s16le_to_f32(&[0, 0, 7]).len(), 1);
    }

    #[test]
    fn ms_conversions() {
        assert_eq!(samples_to_ms(16), 1);
        assert_eq!(samples_to_ms(16_000), 1000);
        assert_eq!(samples_to_ms(8), 1); // rounds half up
        assert_eq!(samples_to_ms(7), 0);
    }

    #[test]
    fn a_chunk_goes_at_most_one_max_gap_after_the_next_sample() {
        assert_eq!(place_chunk(100, 50), 50, "an overlap stays");
        assert_eq!(place_chunk(100, 3200), 3200);
        assert_eq!(place_chunk(100, 100 + MAX_GAP_SAMPLES + 1), 100 + MAX_GAP_SAMPLES);
        assert_eq!(place_chunk(u64::MAX - 5, u64::MAX), u64::MAX);
    }

    #[test]
    fn wav_round_trip_is_exact() {
        let dir = tempfile::tempdir().expect("tempdir");
        let p = dir.path().join("a.wav");
        let ints: Vec<i16> = (0..1000).map(|i| ((i * 37) % 2000 - 1000) as i16).collect();
        let mut w = WavAppender::create(&p).expect("create");
        w.append_i16(&ints[..400]).expect("append");
        w.append_i16(&ints[400..]).expect("append");
        assert_eq!(w.samples(), 1000);
        w.finish().expect("finish");
        let back = read_wav(&p).expect("read");
        assert_eq!(back, ints.iter().map(|&v| i16_to_f32(v)).collect::<Vec<_>>());
    }
}
