#!/usr/bin/env bash
# PackSquash (17/12/2026, dono): enxuga PNG/JSON SEM PERDA antes do cofre. Roda na Action, nunca no PC do jogador.
#   bash .github/astrea/packsquash.sh <pasta do pack> [pasta do cache]
# Cor e pixel transparente ficam intactos (RenderType.eyes soma RGB mesmo com alfa zero; marcarPng do cofre exige
# PNG que termina em IEND). O cofre guarda cada arquivo sem compactar: o que sai daqui é o que o jogador não baixa.
# Cache (actions/cache): arquivo já otimizado antes (mesmo caminho + mesmo conteúdo) não passa de novo no PackSquash;
# o pack inteiro leva ~90 min na máquina do GitHub, só o que mudou leva minutos. O cache é refeito a cada rodada só com
# os arquivos atuais (não cresce). Só troca a pasta do pack no fim, depois de conferir que nenhum arquivo ficou de fora.
# Qualquer erro = sai != 0 e o pack fica como veio do repo da Angela.
set -euo pipefail
PACK=$(cd "$1" && pwd)
CACHE=${2:-}
T=$(mktemp -d)
cd "$T"

curl -fsSL -o ps.zip https://github.com/ComunidadAylas/PackSquash/releases/download/v0.4.1/packsquash-x86_64-unknown-linux-musl.zip
echo '9898d771ec4faa2528e768610c99997f94cae570ee867b4af1b8aa56cce44ce4  ps.zip' | sha256sum -c -
unzip -q -o ps.zip packsquash
chmod +x packsquash

mkdir sq_in sq_out cache_novo
for x in assets data pack.mcmeta pack.png; do
    if [ -e "$PACK/$x" ]; then cp -r "$PACK/$x" sq_in/; fi
done
find sq_in -name '*.bbmodel' -delete
(cd sq_in && find . -type f | LC_ALL=C sort) > antes.txt

# chave do cache = sha256 de (caminho + conteúdo); tudo num processo só (em bash eram ~5 min)
python3 - "$CACHE" <<'PY'
import hashlib, os, shutil, sys
cache = sys.argv[1]
reusados = 0
with open('antes.txt') as fa, open('chaves.txt', 'w') as fc:
    for f in fa.read().splitlines():
        src = os.path.join('sq_in', f)
        h = hashlib.sha256(f.encode() + b'\0')
        with open(src, 'rb') as fh: h.update(fh.read())
        k = h.hexdigest()
        fc.write(k + ' ' + f + '\n')
        c = os.path.join(cache, k) if cache else ''
        if c and f != './pack.mcmeta' and os.path.isfile(c):
            dst = os.path.join('sq_out', f)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copyfile(c, dst)
            os.remove(src)
            reusados += 1
print('cache: %d arquivos reaproveitados' % reusados)
PY
falta=$(cd sq_in && find . -type f | wc -l)
echo "PackSquash: $falta arquivos pra otimizar"

cat > sq.toml <<EOF
pack_directory = '$T/sq_in'
output_file_path = '$T/sq.zip'
recompress_compressed_files = false
zip_compression_iterations = 1
automatic_minecraft_quirks_detection = false
work_around_minecraft_quirks = []
allow_mods = []

['**/*?.png']
color_quantization_target = 'none'
skip_alpha_optimizations = true
image_data_compression_iterations = 5

['**/*?.{json,jsonc,mcmeta}']
minify_json = true
delete_bloat_keys = false

['**/*?.ogg']
transcode_ogg = false

['**/*.{txt,md,vsh,fsh,disabled}']
force_include = true
EOF

./packsquash sq.toml
unzip -q -o sq.zip -d sq_out

(cd sq_out && find . -type f | LC_ALL=C sort) > depois.txt
if ! diff -q antes.txt depois.txt > /dev/null; then
    echo "::warning::PackSquash deixou arquivos de fora ou criou arquivos:"
    diff antes.txt depois.txt | head -20
    exit 1
fi
echo "PackSquash: $(du -sm "$PACK" | cut -f1) MB no repo -> $(du -sm sq_out | cut -f1) MB ($(wc -l < depois.txt) arquivos)"

if [ -n "$CACHE" ]; then
    python3 - <<'PY'
import os, shutil
for linha in open('chaves.txt').read().splitlines():
    k, f = linha.split(' ', 1)
    shutil.copyfile(os.path.join('sq_out', f), os.path.join('cache_novo', k))
PY
fi

for x in assets data pack.mcmeta pack.png; do
    if [ -e "sq_out/$x" ]; then
        rm -rf "${PACK:?}/$x"
        mv "sq_out/$x" "$PACK/$x"
    fi
done

if [ -n "$CACHE" ]; then
    rm -rf "${CACHE:?}"
    mv cache_novo "$CACHE"
fi
cd /
rm -rf "${T:?}"
