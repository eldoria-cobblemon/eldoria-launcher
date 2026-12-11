// App Astrea do celular (Android, astrea_mobile/app): publica o "celular.json", a lista assinada do que o celular
// faz diferente do PC. O app baixa o manifest.json do PC (assinado) + este celular.json (assinado com a MESMA chave)
// e monta a pasta do jogo: arquivos do PC MENOS "fora" MAIS "extras" (pack leve, astrea-leve), com o pack trocado.
//
// Tudo fica na Release "celular" do repo público do launcher (nunca "Latest": o instalador do PC usa releases/latest).
// Arquivos nossos vão cifrados (mesma chave/formato do cifra.mjs). O APK vai em claro (é o app).
//
// Uso (no PC do dono, ou na Action com ELDORIA_CHAVE_PRIVADA + ASTREA_CHAVE_CIFRA):
//   node publicador/celular.mjs config               -> fora/ram/jvm/opções de astrea_mobile/celular_config.json
//   node publicador/celular.mjs leve <jar>           -> mod astrea-leve
//   node publicador/celular.mjs pack [<zip do pack>] -> gera o pack leve (gera_pack_leve.py) do pack do manifesto
//   node publicador/celular.mjs apk <Astrea.apk> <versionCode> <versao>
//   node publicador/celular.mjs ver                  -> mostra o celular.json no ar
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { lerChave, cifrarArquivo, decifrarBuffer, nomeOpaco } from './cifra.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const REPO = 'eldoria-cobblemon/eldoria-launcher'
const TAG = 'celular'
const BASE = `https://github.com/${REPO}/releases/download/${TAG}/`
const MANIFESTO = `https://eldoria-cobblemon.github.io/eldoria-launcher/manifest.json`
const CONFIG = path.resolve(AQUI, '..', '..', 'astrea_mobile', 'celular_config.json')
const GERA_PACK = process.env.GERA_PACK_LEVE || path.resolve(AQUI, '..', '..', 'astrea_mobile', 'gera_pack_leve.py')
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'py' : 'python3')

const log = (...a) => console.log(...a)
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex')
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

function chavePrivada() {
    const pem = process.env.ELDORIA_CHAVE_PRIVADA || fs.readFileSync(path.join(os.homedir(), '.eldoria-launcher', 'chave_privada.pem'), 'utf8')
    return crypto.createPrivateKey(pem)
}
const privada = chavePrivada()
const publica = crypto.createPublicKey(privada)

async function baixar(url) {
    for (let i = 1; ; i++) {
        try {
            const r = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'astrea-celular-publicador' } })
            if (r.status === 404) return null
            if (!r.ok) throw new Error('HTTP ' + r.status)
            return Buffer.from(await r.arrayBuffer())
        } catch (e) { if (i >= 4) throw new Error(url + ': ' + e.message) }
    }
}

function garantirRelease() {
    try { gh('release', 'view', TAG, '--repo', REPO, '--json', 'tagName') } catch {
        gh('release', 'create', TAG, '--repo', REPO, '--latest=false', '--title', 'Celular (automático)',
            '--notes', 'Arquivos do app Astrea do celular. Não é o instalador do PC.')
    }
}

function subir(arq, nome) {
    garantirRelease()
    const tmp = path.join(os.tmpdir(), nome)
    if (path.resolve(arq) !== path.resolve(tmp)) fs.copyFileSync(arq, tmp)
    gh('release', 'upload', TAG, tmp, '--repo', REPO, '--clobber')
    if (path.resolve(arq) !== path.resolve(tmp)) fs.unlinkSync(tmp)
    return BASE + nome
}

// Lê pela API (gh release download): o link público de download fica em cache e devolvia o celular.json antigo.
async function lerCelular() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'celler-'))
    let corpo = null, sig = null
    try {
        gh('release', 'download', TAG, '--repo', REPO, '-p', 'celular.json', '-p', 'celular.json.sig', '-D', dir, '--clobber')
        corpo = fs.readFileSync(path.join(dir, 'celular.json'))
        sig = fs.readFileSync(path.join(dir, 'celular.json.sig'), 'utf8').trim()
    } catch { /* ainda não existe */ }
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f))
    fs.rmdirSync(dir)
    if (!corpo) return { formato: 1, seq: 0, app: null, fora: [], extras: [], trocaPack: {}, jvm: {}, opcoes: {} }
    if (!crypto.verify(null, corpo, publica, Buffer.from(sig, 'base64'))) throw new Error('celular.json no ar com assinatura inválida. Nada publicado.')
    return JSON.parse(corpo.toString('utf8'))
}

async function gravar(c) {
    c.seq = (c.seq || 0) + 1
    c.atualizado = new Date().toISOString()
    const corpo = Buffer.from(JSON.stringify(c, null, 1))
    const sig = crypto.sign(null, corpo, privada).toString('base64')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cel-'))
    fs.writeFileSync(path.join(dir, 'celular.json'), corpo)
    fs.writeFileSync(path.join(dir, 'celular.json.sig'), sig)
    garantirRelease()
    // .sig primeiro? Não: o app baixa os dois e só aceita se baterem; um intervalo curto só faz ele tentar de novo.
    gh('release', 'upload', TAG, path.join(dir, 'celular.json'), path.join(dir, 'celular.json.sig'), '--repo', REPO, '--clobber')
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f))
    fs.rmdirSync(dir)
    log(`celular.json #${c.seq} publicado`)
}

// Arquivo nosso cifrado com nome opaco: devolve a entrada pro "extras".
function extraCifrado(caminho, arq) {
    const chave = lerChave()
    const s = sha256(fs.readFileSync(arq))
    const nome = `c-${nomeOpaco(chave, s)}.bin`
    const tmp = path.join(os.tmpdir(), nome)
    const info = cifrarArquivo(chave, arq, tmp)
    const url = subir(tmp, nome)
    fs.unlinkSync(tmp)
    return { caminho, url, sha256: info.sha256, size: info.size, modo: 'sempre', cifrado: info.cifrado }
}

function porExtra(c, entrada, prefixo) {
    c.extras = (c.extras || []).filter((e) => !(prefixo ? e.caminho.startsWith(prefixo) : e.caminho === entrada.caminho))
    c.extras.push(entrada)
    c.extras.sort((a, b) => (a.caminho < b.caminho ? -1 : 1))
}

const [cmd, ...args] = process.argv.slice(2)
const c = await lerCelular()

if (cmd === 'ver') {
    log(JSON.stringify(c, null, 1))
} else if (cmd === 'config') {
    const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'))
    for (const k of ['fora', 'trocaPack', 'jvm', 'opcoes', 'servidor']) if (cfg[k] !== undefined) c[k] = cfg[k]
    await gravar(c)
} else if (cmd === 'leve') {
    const jar = args[0]
    if (!jar || !/^astrea-leve-.+\.jar$/.test(path.basename(jar))) throw new Error('uso: leve <astrea-leve-x.y.z.jar>')
    porExtra(c, extraCifrado('mods/' + path.basename(jar), jar), 'mods/astrea-leve-')
    await gravar(c)
} else if (cmd === 'pack') {
    // pack do PC: o zip passado ou o do manifesto no ar (baixa e decifra)
    const m = JSON.parse((await baixar(MANIFESTO)).toString('utf8'))
    const nomePc = Object.keys(c.trocaPack || {})[0] || 'ASTREA COBBLEMON.zip'
    const nomeCel = (c.trocaPack || {})[nomePc] || 'ASTREA_CELULAR.zip'
    const ent = m.arquivos.find((a) => a.caminho === 'resourcepacks/' + nomePc)
    if (!ent) throw new Error('manifesto sem resourcepacks/' + nomePc)
    if (c.packBase === ent.sha256 && !process.env.FORCAR) { log('pack do celular já é do pack atual'); process.exit(0) }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'celpack-'))
    const zipPc = path.join(dir, 'pc.zip')
    if (args[0]) fs.copyFileSync(args[0], zipPc)
    else {
        let b = await baixar(ent.url)
        if (ent.cifrado) b = decifrarBuffer(lerChave(), b)
        fs.writeFileSync(zipPc, b)
    }
    if (sha256(fs.readFileSync(zipPc)) !== ent.sha256) throw new Error('o zip do pack não é o do manifesto')
    const zipCel = path.join(dir, nomeCel)
    fs.copyFileSync(zipPc, zipCel)
    execFileSync(PY, [GERA_PACK, zipCel, '64', '64'], { stdio: 'inherit' })   // reescreve no lugar (original = .orig.zip)
    fs.rmSync(zipCel.replace(/\.zip$/, '.orig.zip'), { force: true })
    porExtra(c, extraCifrado('resourcepacks/' + nomeCel, zipCel))
    c.packBase = ent.sha256
    c.trocaPack = { [nomePc]: nomeCel }
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f))
    fs.rmdirSync(dir)
    await gravar(c)
} else if (cmd === 'apk') {
    const [apk, code, versao] = args
    if (!apk || !/^\d+$/.test(code || '') || !versao) throw new Error('uso: apk <Astrea.apk> <versionCode> <versao>')
    const nome = `Astrea-${versao}.apk`
    const url = subir(apk, nome)
    // link fixo pra mandar pros jogadores (sempre a última)
    subir(apk, 'Astrea.apk')
    c.app = { versionCode: Number(code), versao, url, sha256: sha256(fs.readFileSync(apk)), size: fs.statSync(apk).size }
    await gravar(c)
} else {
    log('comandos: ver | config | leve <jar> | pack [zip] | apk <apk> <versionCode> <versao>')
    process.exit(1)
}
