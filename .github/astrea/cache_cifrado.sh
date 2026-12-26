#!/usr/bin/env bash
# Cache do PackSquash CIFRADO (21/12/2026, revisão de segurança das skins).
# O repo do launcher é PÚBLICO e o cache do actions/cache guardava o pack inteiro otimizado SEM cifra (todas as
# skins/modelos da Angela, ~300 MB). Workflow de PR vindo de fork consegue restaurar cache do ramo padrão, então
# o cache agora só existe cifrado com um segredo que PR de fork não recebe. Sem chave = nunca grava nada aberto.
#   CHAVE_CACHE=... bash cache_cifrado.sh abre  <pasta cifrada restaurada> <pasta aberta pro packsquash.sh>
#   CHAVE_CACHE=... bash cache_cifrado.sh fecha <pasta aberta>            <pasta cifrada que o cache salva>
set -euo pipefail
modo=${1:?modo}; de=${2:?origem}; para=${3:?destino}
if [ -z "${CHAVE_CACHE:-}" ]; then echo "::error::Falta a chave do cache do PackSquash"; exit 1; fi
export SENHA_CACHE="astrea-packsquash-cache-v2:$CHAVE_CACHE"
ARQ=cache.tar.cif

case "$modo" in
  abre)
    mkdir -p "$para"
    if [ -f "$de/$ARQ" ]; then
      if openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -pass env:SENHA_CACHE -in "$de/$ARQ" \
           | tar -x -C "$para"; then
        echo "cache: $(find "$para" -type f | wc -l) arquivos abertos"
      else
        echo "::warning::Cache do PackSquash ilegível, segue sem ele."
        find "$para" -mindepth 1 -delete
      fi
    else
      echo "cache: vazio"
    fi
    ;;
  fecha)
    mkdir -p "$para"
    tar -c -C "$de" . | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -salt -pass env:SENHA_CACHE -out "$para/$ARQ"
    # Na pasta que vai pro cache só pode existir o arquivo cifrado.
    if [ "$(ls -A "$para")" != "$ARQ" ]; then echo "::error::Pasta do cache com arquivo aberto"; exit 1; fi
    echo "cache: $(find "$de" -type f | wc -l) arquivos cifrados ($(du -m "$para/$ARQ" | cut -f1) MB)"
    ;;
  *) echo "modo desconhecido: $modo"; exit 2 ;;
esac
