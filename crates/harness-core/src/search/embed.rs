//! Embedders (semantic search, v2): text to vectors. The real one is the `harness-embed` helper
//! process the host starts; tests use `FakeEmbedder`. Vectors are stored as little-endian `f32`
//! blobs and compared by dot product (they are L2 normalized, so this is the cosine).

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

/// Turns text into vectors. `passages` are document chunks, `query` the user's search text (some
/// models embed the two sides differently). Every vector has `dim()` values and length 1.
pub trait Embedder: Send + Sync {
    /// Identifies the model: stored vectors of another model id are thrown away and made again.
    fn model_id(&self) -> &str;
    fn dim(&self) -> usize;
    fn passages(&self, texts: &[&str]) -> anyhow::Result<Vec<Vec<f32>>>;
    fn query(&self, text: &str) -> anyhow::Result<Vec<f32>>;
    /// Vector hits scoring this or less are dropped. Depends on the model: with some, every pair
    /// of texts scores well above 0.
    fn min_similarity(&self) -> f32 {
        0.0
    }
}

/// `v` as a blob: 4 little-endian bytes per value.
pub fn encode(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|f| f.to_le_bytes()).collect()
}

/// A blob of `encode` back to values (trailing bytes that make no value are dropped).
pub fn decode(blob: &[u8]) -> Vec<f32> {
    blob.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect()
}

pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// The dot product of a stored blob with `q`, without decoding into a new vector. `None` when the
/// blob has another length (another dimension).
pub fn dot_blob(blob: &[u8], q: &[f32]) -> Option<f32> {
    if blob.len() != q.len() * 4 {
        return None;
    }
    Some(blob.as_chunks::<4>().0.iter().zip(q).map(|(b, y)| f32::from_le_bytes(*b) * y).sum())
}

/// `v` scaled to length 1 (a zero vector stays zero).
pub fn normalize(mut v: Vec<f32>) -> Vec<f32> {
    let len = dot(&v, &v).sqrt();
    if len > 0.0 {
        v.iter_mut().for_each(|x| *x /= len);
    }
    v
}

/// A deterministic embedder for tests: a bag of words (lowercase letters and digits) hashed into
/// `dim` values, normalized. Texts that share words are close; texts with no shared word have a
/// score of 0. Counts its calls, can wait `delay` per `passages` call and can be made to fail.
#[doc(hidden)]
pub struct FakeEmbedder {
    pub model: String,
    pub dim: usize,
    pub delay: Duration,
    /// `passages` calls and texts embedded so far.
    pub calls: AtomicUsize,
    pub texts: AtomicUsize,
    pub fail: AtomicBool,
    /// What `min_similarity` returns (0 by default).
    pub min_similarity: f32,
}

impl FakeEmbedder {
    pub fn new(model: &str) -> Self {
        Self {
            model: model.into(),
            dim: 64,
            delay: Duration::ZERO,
            calls: AtomicUsize::new(0),
            texts: AtomicUsize::new(0),
            fail: AtomicBool::new(false),
            min_similarity: 0.0,
        }
    }

    pub fn with_delay(model: &str, delay: Duration) -> Self {
        Self { delay, ..Self::new(model) }
    }

    pub fn vector(&self, text: &str) -> Vec<f32> {
        let mut v = vec![0.0; self.dim];
        for word in text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
            // FNV-1a: stable across runs and builds.
            let mut h: u64 = 0xcbf2_9ce4_8422_2325;
            for b in word.to_lowercase().bytes() {
                h ^= u64::from(b);
                h = h.wrapping_mul(0x0100_0000_01b3);
            }
            v[(h % self.dim as u64) as usize] += 1.0;
        }
        normalize(v)
    }
}

impl Embedder for FakeEmbedder {
    fn model_id(&self) -> &str {
        &self.model
    }

    fn dim(&self) -> usize {
        self.dim
    }

    fn passages(&self, texts: &[&str]) -> anyhow::Result<Vec<Vec<f32>>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if !self.delay.is_zero() {
            std::thread::sleep(self.delay);
        }
        anyhow::ensure!(!self.fail.load(Ordering::SeqCst), "made-up embedder failure");
        self.texts.fetch_add(texts.len(), Ordering::SeqCst);
        Ok(texts.iter().map(|t| self.vector(t)).collect())
    }

    fn query(&self, text: &str) -> anyhow::Result<Vec<f32>> {
        anyhow::ensure!(!self.fail.load(Ordering::SeqCst), "made-up embedder failure");
        Ok(self.vector(text))
    }

    fn min_similarity(&self) -> f32 {
        self.min_similarity
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blobs_round_trip_little_endian() {
        let v = [1.0f32, -0.5, 0.25, f32::MIN_POSITIVE];
        let blob = encode(&v);
        assert_eq!(blob.len(), 16);
        assert_eq!(&blob[..4], &1.0f32.to_le_bytes());
        assert_eq!(decode(&blob), v);
        assert_eq!(dot_blob(&blob, &v), Some(dot(&v, &v)));
        assert_eq!(dot_blob(&blob, &v[..3]), None);
    }

    #[test]
    fn the_fake_is_normalized_and_shared_words_score_higher() {
        let e = FakeEmbedder::new("fake");
        let a = e.vector("the orchard has apple trees");
        assert!((dot(&a, &a) - 1.0).abs() < 1e-5);
        let near = e.vector("apple trees");
        let far = e.vector("kernel scheduler");
        assert!(dot(&a, &near) > dot(&a, &far));
        assert_eq!(e.vector("Apple"), e.vector("apple"));
        assert_eq!(e.vector("!!"), vec![0.0; 64]);
    }
}
