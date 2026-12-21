"""Tarteel'in Kuran'a özel Whisper modelini tarayıcıda (transformers.js) çalışacak ONNX biçimine çevirir.

GitHub Actions üzerinde çalışır (.github/workflows/model.yml). Yerelde:
    pip install -r scripts/model-requirements.txt
    python scripts/convert-model.py tarteel-ai/whisper-base-ar-quran out/whisper-quran
"""
import json
import os
import shutil
import subprocess
import sys

from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoProcessor, GenerationConfig

model_id, out_dir = sys.argv[1], sys.argv[2]
# Tokenizer ve dil ayarları, modelin türetildiği orijinal Whisper'dan alınır.
base_id = sys.argv[3] if len(sys.argv) > 3 else "openai/whisper-base"
raw_dir = out_dir + "-raw"

subprocess.run(
    ["optimum-cli", "export", "onnx", "--model", model_id,
     "--task", "automatic-speech-recognition-with-past", raw_dir],
    check=True,
)
print("Dışa aktarılan dosyalar:", sorted(os.listdir(raw_dir)))

os.makedirs(os.path.join(out_dir, "onnx"), exist_ok=True)
for name in ["encoder_model", "decoder_model_merged"]:
    src = os.path.join(raw_dir, name + ".onnx")
    if not os.path.exists(src):
        sys.exit(f"{src} bulunamadı")
    dst = os.path.join(out_dir, "onnx", name + "_quantized.onnx")
    quantize_dynamic(src, dst, weight_type=QuantType.QUInt8, extra_options={"EnableSubgraph": True})
    print(name, os.path.getsize(src) // 1_000_000, "MB ->", os.path.getsize(dst) // 1_000_000, "MB")

shutil.copy(os.path.join(raw_dir, "config.json"), os.path.join(out_dir, "config.json"))
AutoProcessor.from_pretrained(base_id).save_pretrained(out_dir)
GenerationConfig.from_pretrained(base_id).save_pretrained(out_dir)

with open(os.path.join(out_dir, "SOURCE.json"), "w") as f:
    json.dump({"model": model_id, "tokenizer_and_generation_config": base_id}, f)
print("Sonuç:", sorted(os.listdir(out_dir)), sorted(os.listdir(os.path.join(out_dir, "onnx"))))
