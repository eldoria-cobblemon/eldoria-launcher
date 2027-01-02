// Cofre de Astrea (ACOF2): empacota o resourcepack num .dat cifrado por-arquivo, que só o mod astrea-cofre abre em
// jogo (com a chave que o servidor entrega depois do selo). Quem tiver a chave também pode decifrar. O pack não vira
// zip em claro no disco durante o jogo. Formato IGUAL ao tools/cofre/cifra_pack.py (empacotar) e ao mod:
//   "ACOF2"(5) + u32BE(tamIndice) + nonce(12) + indiceCifrado + [ por arquivo: nonce(12) + cifrado + tag(16) ]
//   índice (cifrado) = {caminho: [offsetRelativo, tamanho]} em JSON compacto UTF-8.
//
// Chave do cofre (32 bytes, SÓ do Astrea): ASTREA_CHAVE_COFRE em base64 (segredo da Action) ou
// ~/.eldoria-launcher/chave_cofre.bin (PC do dono). NUNCA vai embutida no launcher (diferente da chave de cifra):
// o cliente só a recebe do servidor em runtime. A MESMA chave fica no host em config/astrea_cofre/cofre.chave (hex).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { crc32 } from 'node:zlib'

export const MAGIA2 = Buffer.from('ACOF2')
export const ARQ_CHAVE = path.join(os.homedir(), '.eldoria-launcher', 'chave_cofre.bin')

export function lerChaveCofre() {
    let chave
    if (process.env.ASTREA_CHAVE_COFRE) {
        const texto = process.env.ASTREA_CHAVE_COFRE.trim()
        chave = Buffer.from(texto, 'base64')
        if (chave.toString('base64') !== texto) throw new Error('ASTREA_CHAVE_COFRE precisa estar em base64 válido')
    }
    else if (process.env.GITHUB_ACTIONS === 'true') throw new Error('Falta o segredo ASTREA_CHAVE_COFRE')
    else if (fs.existsSync(ARQ_CHAVE)) chave = fs.readFileSync(ARQ_CHAVE)
    else throw new Error('Sem chave do cofre (ASTREA_CHAVE_COFRE ou ' + ARQ_CHAVE + ')')
    if (chave.length !== 32) throw new Error('Chave do cofre com tamanho errado (precisa 32 bytes)')
    return chave
}

// 30/12/2026: nonce sai do conteúdo (caminho + sha256, com a chave), não do acaso. Arquivo que não mudou cifra igual na
// publicação seguinte, e o launcher baixa só os pedaços novos. O mesmo nonce só se repete com o mesmo arquivo inteiro.
function gcm(chave, rotulo, dados) {
    const nonce = crypto.createHmac('sha256', chave).update('astrea-nonce-v1\0').update(rotulo).update('\0')
        .update(crypto.createHash('sha256').update(dados).digest()).digest().subarray(0, 12)
    const c = crypto.createCipheriv('aes-256-gcm', chave, nonce)
    const ct = Buffer.concat([c.update(dados), c.final(), c.getAuthTag()]) // cifrado + tag(16), igual ao Python
    return { nonce, ct }
}

function listaArquivos(pasta, ignorar) {
    const arqs = []
    const anda = (dir, pre) => {
        for (const nome of fs.readdirSync(dir).sort()) {
            const abs = path.join(dir, nome)
            const rel = pre ? pre + '/' + nome : nome
            if (ignorar(rel)) continue
            const st = fs.lstatSync(abs)
            if (st.isDirectory()) anda(abs, rel)
            else if (st.isFile()) arqs.push([rel, abs])
            else throw new Error('Link ou arquivo especial no pack: ' + rel)
        }
    }
    anda(pasta, '')
    arqs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    return arqs
}

// Corte dos pedaços: depende do nome do arquivo, então entrar ou sair um arquivo só muda o pedaço em volta dele.
const PEDACO_MIN = 256 * 1024
const PEDACO_MAX = 4 * 1048576
const cortaAqui = (rel, tam) => tam >= PEDACO_MAX ||
    (tam >= PEDACO_MIN && crypto.createHash('sha256').update(rel).digest()[0] < 8)

// Lista pro manifesto: "tamanho:sha256(base64)" de cada pedaço do .dat, na ordem. É hash do .dat já cifrado.
export function listaPedacos(saida, tamanhos) {
    let pos = 0
    const lista = tamanhos.map((n) => {
        const h = crypto.createHash('sha256').update(saida.subarray(pos, pos + n)).digest('base64')
        pos += n
        return n + ':' + h
    })
    if (pos !== saida.length) throw new Error('Pedaços não fecham o tamanho do pack')
    return lista.join(',')
}

// Empacota a pasta num Buffer ACOF2. Offsets no índice são RELATIVOS ao início da região de arquivos.
export function marcarPng(chave, rel, dados) {
    // Metadado autenticado de origem, sem identificar jogador nem alterar pixels.
    if (!/^assets\/(?:astrea(?:_[a-z0-9_]+)?|eldoria_minigames)\/textures\/.+\.png$/.test(rel)) return dados
    if (dados.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
        dados.subarray(-12).toString('hex') !== '0000000049454e44ae426082') return dados
    const mac = crypto.createHmac('sha256', chave).update('astrea-png-v1\0').update(rel).update('\0').update(dados).digest('hex')
    const texto = Buffer.from('tEXtAstrea\0v1:' + mac, 'ascii')
    const bloco = Buffer.alloc(8 + texto.length)
    bloco.writeUInt32BE(texto.length - 4)
    texto.copy(bloco, 4)
    bloco.writeUInt32BE(crc32(texto), bloco.length - 4)
    return Buffer.concat([dados.subarray(0,-12), bloco, dados.subarray(-12)])
}

export function empacotar(chave, pasta, ignorar = () => false, marcar = false) {
    const corpo = []
    const tamanhos = []
    let aberto = 0
    let pos = 0
    const indice = Object.create(null)
    // Detecta republicação sem repetir nonces GCM e sem expor o hash do conteúdo no manifesto público.
    const identidade = crypto.createHmac('sha256', chave).update('astrea-pack-v2\0')
    for (const [rel, abs] of listaArquivos(pasta, ignorar)) {
        const original = fs.readFileSync(abs)
        const dados = marcar ? marcarPng(chave, rel, original) : original
        if (dados.length + 28 > 128 * 1048576) throw new Error('Recurso grande demais: ' + rel)
        identidade.update(rel).update('\0').update(crypto.createHash('sha256').update(dados).digest())
        const { nonce, ct } = gcm(chave, 'arq:' + rel, dados)
        const entrada = Buffer.concat([nonce, ct])
        indice[rel] = [pos, entrada.length]
        corpo.push(entrada)
        pos += entrada.length
        aberto += entrada.length
        if (cortaAqui(rel, aberto)) { tamanhos.push(aberto); aberto = 0 }
    }
    if (aberto) tamanhos.push(aberto)
    const idxJson = Buffer.from(JSON.stringify(indice), 'utf8')
    if (idxJson.length + 16 > 16 * 1048576) throw new Error('Índice grande demais para o mod')
    const { nonce: idxNonce, ct: idxCt } = gcm(chave, 'indice', idxJson)
    const tam = Buffer.alloc(4)
    tam.writeUInt32BE(idxCt.length, 0)
    const cabeca = Buffer.concat([MAGIA2, tam, idxNonce, idxCt])
    return { saida: Buffer.concat([cabeca, ...corpo]), pedacos: [cabeca.length, ...tamanhos], n: Object.keys(indice).length, identidade: identidade.digest('hex') }
}

// CLI: node cofre_pack.mjs <pasta> <saida.dat>
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('cofre_pack.mjs')) {
    const [, , pasta, saida] = process.argv
    if (!pasta || !saida) {
        console.error('uso: node cofre_pack.mjs <pasta> <saida.dat>')
        process.exit(1)
    }
    const { saida: blob, n } = empacotar(lerChaveCofre(), pasta)
    fs.writeFileSync(saida, blob)
    console.log(`ok ACOF2: ${n} arquivos -> ${saida} (${blob.length.toLocaleString()} b)`)
}
