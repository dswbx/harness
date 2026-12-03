//! BERT embedder on candle (CPU) for `BAAI/bge-small-en-v1.5`: CLS pooling, L2 normalized.

use std::path::Path;

use anyhow::{Context, anyhow};
use candle_core::{DType, Device, IndexOp, Tensor};
use candle_nn::VarBuilder;
use candle_transformers::models::bert::{BertModel, Config, DTYPE};
use tokenizers::{PaddingParams, PaddingStrategy, Tokenizer, TruncationParams};

use crate::protocol::{Embedder, Kind, l2_normalize};

/// Longest input in tokens (BERT position limit). Longer texts are cut.
const MAX_TOKENS: usize = 512;
/// Texts per forward pass, to bound memory when a request carries many texts.
const MAX_BATCH: usize = 16;

pub struct BertEmbedder {
    model: BertModel,
    tokenizer: Tokenizer,
    dim: usize,
}

impl BertEmbedder {
    /// Loads `config.json`, `tokenizer.json` and `model.safetensors` from `dir`.
    pub fn load(dir: &Path) -> anyhow::Result<Self> {
        let read = |name: &str| std::fs::read(dir.join(name)).with_context(|| format!("read {}", dir.join(name).display()));
        let config: Config = serde_json::from_slice(&read("config.json")?).context("parse config.json")?;
        let mut tokenizer = Tokenizer::from_bytes(read("tokenizer.json")?).map_err(|e| anyhow!("load tokenizer.json: {e}"))?;
        let pad_token = "[PAD]".to_string();
        let pad_id = tokenizer.token_to_id(&pad_token).unwrap_or(0);
        tokenizer.with_padding(Some(PaddingParams { strategy: PaddingStrategy::BatchLongest, pad_id, pad_token, ..Default::default() }));
        tokenizer.with_truncation(Some(TruncationParams { max_length: MAX_TOKENS, ..Default::default() })).map_err(|e| anyhow!("set truncation: {e}"))?;
        // Read into memory, not mmap: the crate forbids `unsafe`.
        let weights = read("model.safetensors")?;
        let vb = VarBuilder::from_buffered_safetensors(weights, DTYPE, &Device::Cpu).context("load model.safetensors")?;
        let model = BertModel::load(vb, &config).context("build BERT model")?;
        Ok(Self { model, tokenizer, dim: config.hidden_size })
    }

    fn embed_batch(&self, texts: &[String]) -> anyhow::Result<Vec<Vec<f32>>> {
        let encodings = self.tokenizer.encode_batch(texts.to_vec(), true).map_err(|e| anyhow!("tokenize: {e}"))?;
        let device = &self.model.device;
        let rows = |f: fn(&tokenizers::Encoding) -> &[u32]| -> candle_core::Result<Tensor> {
            let rows = encodings.iter().map(|e| Tensor::new(f(e), device)).collect::<candle_core::Result<Vec<_>>>()?;
            Tensor::stack(&rows, 0)
        };
        let ids = rows(tokenizers::Encoding::get_ids)?;
        let mask = rows(tokenizers::Encoding::get_attention_mask)?;
        let type_ids = ids.zeros_like()?;
        let hidden = self.model.forward(&ids, &type_ids, Some(&mask))?;
        // CLS pooling: the first token of each row.
        let cls = hidden.i((.., 0))?.to_dtype(DType::F32)?;
        let mut vectors = cls.to_vec2::<f32>()?;
        vectors.iter_mut().for_each(|v| l2_normalize(v));
        Ok(vectors)
    }
}

impl Embedder for BertEmbedder {
    fn dim(&self) -> usize {
        self.dim
    }

    /// bge v1.5 needs no query prefix for retrieval of short passages, so `kind` is unused.
    fn embed(&mut self, _kind: Kind, texts: &[String]) -> anyhow::Result<Vec<Vec<f32>>> {
        let mut out = Vec::with_capacity(texts.len());
        for chunk in texts.chunks(MAX_BATCH) {
            out.extend(self.embed_batch(chunk)?);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dot(a: &[f32], b: &[f32]) -> f32 {
        a.iter().zip(b).map(|(x, y)| x * y).sum()
    }

    /// Needs the model files: `HARNESS_EMBED_MODEL_DIR=<dir> cargo test -p harness-embed -- --ignored`.
    #[test]
    #[ignore = "needs HARNESS_EMBED_MODEL_DIR"]
    fn real_model_ranks_related_text_higher() {
        let dir = std::env::var("HARNESS_EMBED_MODEL_DIR").expect("set HARNESS_EMBED_MODEL_DIR");
        let mut e = BertEmbedder::load(Path::new(&dir)).expect("load model");
        assert_eq!(e.dim(), 384);
        let q = e.embed(Kind::Query, &["which port does the dev server use".into()]).expect("query");
        let p = e.embed(Kind::Passage, &["Vite listens on localhost:1432".into(), "how to bake sourdough bread".into(), String::new()]).expect("passages");
        assert_eq!(p.len(), 3);
        for v in q.iter().chain(&p) {
            assert_eq!(v.len(), 384);
            assert!((dot(v, v) - 1.0).abs() < 1e-4);
        }
        let (near, far) = (dot(&q[0], &p[0]), dot(&q[0], &p[1]));
        eprintln!("near {near:.4} far {far:.4}");
        assert!(near > far, "near {near} far {far}");

        // Batching with padding must not change a vector.
        let alone = e.embed(Kind::Passage, &["Vite listens on localhost:1432".into()]).expect("alone");
        assert!(dot(&alone[0], &p[0]) > 0.9999);
    }
}
