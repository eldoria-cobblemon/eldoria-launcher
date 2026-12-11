"""Pack LEVE do celular: texturas grandes pela metade (média de 2x2) só onde o modelo normaliza a UV pelo tamanho
declarado ou usa UV 0-16: textures/{item,pokemon,armor,asas,capas,entity,block}. GUI e fonte ficam INTACTAS (as telas
dos nossos mods desenham com coordenada em pixel). Uso: py astrea_mobile/gera_pack_leve.py <pack.zip> [min_lado=64] [teto_itens=256]   (reescreve o zip no lugar; original vira .orig.zip)
teto_itens (06/12): item/block reduzidos até o quadro ter no máx. esse lado (animação com width/height = mcmeta ajustado). Todo PNG de textures/item entra no atlas de blocos no boot
(usado ou não), e no celular o atlas + as imagens abertas pra montá-lo estouravam o limite de 3 GB da Samsung."""
import io, json, os, re, shutil, sys, zipfile
from PIL import Image

PASTAS = re.compile(r"^assets/[^/]+/textures/(item|items|pokemon|armor|asas|capas|entity|block|blocks)/")


ITENS = re.compile(r"^assets/[^/]+/textures/(item|items|block|blocks)/")


def fator(n, w, h, quadro, min_lado, teto_itens):
    """Quanto dividir. Fora de item/block: 2. Item/block: o menor 2^k que deixa o QUADRO (frame da animação ou a
    imagem toda) com lado <= teto_itens, sem quebrar a divisão exata e sem quadro abaixo de 8 px."""
    qw, qh = quadro
    if max(qw, qh) < min_lado:
        return 1
    ok = lambda f: w % f == 0 and h % f == 0 and qw % f == 0 and qh % f == 0 and min(qw, qh) // f >= 8
    if not ITENS.match(n):
        return 2 if ok(2) else 1
    f = 1
    while max(qw, qh) // f > teto_itens and ok(f * 2):
        f *= 2
    if f == 1 and ok(2):
        f = 2
    return f


def fontes(zin, nomes):
    """Imagens de fonte bitmap (fundos dos menus, HUD, glifos): o provedor guarda a imagem inteira na memória NATIVA o
    jogo todo (327 MB no pack de 06/12). O glifo é desenhado na altura do JSON, não no tamanho da imagem, então metade
    da resolução = mesmo tamanho na tela. Só reduz se cada célula da grade dividir por 2 e o glifo tiver >= 32 px de
    altura (texto pequeno fica intacto)."""
    pode, nao = set(), set()
    for n in nomes:
        if not re.match(r"assets/[^/]+/font/.+\.json$", n):
            continue
        try:
            j = json.loads(zin.read(n).decode("utf-8-sig"))
        except Exception:
            continue
        for pv in j.get("providers", []):
            if pv.get("type") != "bitmap" or "file" not in pv:
                continue
            f = pv["file"]
            ns, cam = f.split(":", 1) if ":" in f else ("minecraft", f)
            img = f"assets/{ns}/textures/{cam}"
            if img not in nomes:
                continue
            try:
                w, h = Image.open(io.BytesIO(zin.read(img))).size
                linhas = pv.get("chars") or [""]
                cols = max(len(l) for l in linhas) or 1            # str do json: 1 char = 1 code point (BMP e além)
                gw, gh = w // cols, h // len(linhas)
                ok = (w % cols == 0 and h % len(linhas) == 0 and gw % 2 == 0 and gh % 2 == 0 and gh >= 32)
            except Exception:
                ok = False
            (pode if ok else nao).add(img)
    return pode - nao


def main(caminho, min_lado=64, teto_itens=256):
    orig = caminho[:-4] + ".orig.zip"
    if not os.path.exists(orig):
        shutil.copy2(caminho, orig)
    zin = zipfile.ZipFile(orig)
    nomes = set(zin.namelist())
    # 1º passo: fator de cada PNG (lê só o cabeçalho) e o mcmeta que precisa acompanhar
    fatores, metas = {}, {}
    for n in nomes:
        if not (n.endswith(".png") and PASTAS.match(n)):
            continue
        try:
            w, h = Image.open(io.BytesIO(zin.read(n))).size
        except Exception:
            continue
        quadro = (w, w)  if h > w and h % w == 0 else (w, h)   # faixa de animação vertical
        meta = n + ".mcmeta"
        j = None
        if meta in nomes:
            try:
                j = json.loads(zin.read(meta).decode("utf-8-sig"))
                a = j.get("animation") or {}
                if "width" in a or "height" in a:
                    fw, fh = a.get("width"), a.get("height")
                    fw = fw or (fh if fh and w % fh == 0 else w)     # vanilla: lado que falta = o outro (quadrado)
                    fh = fh or fw
                    quadro = (fw, fh)
            except Exception:
                quadro = (0, 0)                                    # mcmeta que não lemos: não mexe
        f = fator(n, w, h, quadro, min_lado, teto_itens) if quadro != (0, 0) else 1
        if f > 1:
            fatores[n] = f
            if j and "animation" in j and ("width" in j["animation"] or "height" in j["animation"]):
                a = dict(j["animation"])
                for k in ("width", "height"):
                    if k in a:
                        a[k] = a[k] // f
                j["animation"] = a
                metas[meta] = json.dumps(j).encode()
    for img in fontes(zin, nomes):
        fatores[img] = 2
    tmp = caminho + ".tmp"
    antes = depois = 0
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zout:
        for i in zin.infolist():
            n = i.filename
            dados = metas.get(n) or zin.read(i)
            if n in fatores:
                try:
                    im = Image.open(io.BytesIO(dados)).convert("RGBA")
                    antes += im.size[0] * im.size[1] * 4
                    im = im.reduce(fatores[n])
                    depois += im.size[0] * im.size[1] * 4
                    b = io.BytesIO(); im.save(b, "PNG", optimize=False); dados = b.getvalue()
                except Exception as e:
                    print("  pulei", n, e)
            zout.writestr(i, dados)
    os.replace(tmp, caminho)
    print(f"{os.path.basename(caminho)}: {len(fatores)} texturas reduzidas ({len(metas)} animações com quadro ajustado), "
          f"{antes/2**20:.0f} MB -> {depois/2**20:.0f} MB na memória")


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 64, int(sys.argv[3]) if len(sys.argv) > 3 else 256)
