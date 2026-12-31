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
//   node publicador/celular.mjs login <jar>          -> tela de login exclusiva do celular
//   node publicador/celular.mjs pack [<zip do pack>] -> gera o pack leve (gera_pack_leve.py) do pack do manifesto
//   node publicador/celular.mjs apk <Astrea.apk> <versionCode> <versao>
//   node publicador/celular.mjs ver                  -> mostra o celular.json no ar
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { lerChave, cifrarArquivo, campoPedacos, decifrarBuffer, nomeOpaco } from './cifra.mjs'
import { zipDePasta, ignorarPack } from './zip.mjs'
import { empacotar, lerChaveCofre, listaPedacos } from './cofre_pack.mjs'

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
    } catch (erro) {
        if (process.argv[2] !== 'config' || process.env.INICIALIZAR_CELULAR !== '1')
            throw new Error('Não consegui conferir a publicação atual do celular. Nada publicado.', {cause:erro})
    }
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
// lista (cofre_pack.mjs) = o app baixa só os trechos que mudaram; app antigo ignora o campo.
function extraCifrado(caminho, arq, lista) {
    const chave = lerChave()
    const s = sha256(fs.readFileSync(arq))
    const nome = `c-${nomeOpaco(chave, s)}.bin`
    const tmp = path.join(os.tmpdir(), nome)
    const info = cifrarArquivo(chave, arq, tmp)
    const pedacos = lista ? { pedacos: campoPedacos(tmp, lista) } : {}
    const url = subir(tmp, nome)
    fs.unlinkSync(tmp)
    return { caminho, url, sha256: info.sha256, size: info.size, modo: 'sempre', cifrado: info.cifrado, ...pedacos }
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
} else if (cmd === 'login') {
    const jar = args[0]
    const prefixo = 'mods/astrea-login-celular-'
    if (!jar || !/^astrea-login-celular-\d+\.\d+\.\d+\.jar$/.test(path.basename(jar)))
        throw new Error('uso: login <astrea-login-celular-x.y.z.jar>')
    const caminho = 'mods/' + path.basename(jar)
    const sha = sha256(fs.readFileSync(jar))
    if (c.extras.some(e => e.caminho === caminho && e.sha256 === sha)) {
        log('Esta versão do login já está publicada.')
    } else {
        const extra = extraCifrado(caminho, jar)
        const atual = await lerCelular()
        if (atual.seq !== c.seq) throw new Error('O manifesto mudou durante o envio. Tente novamente.')
        porExtra(atual, extra, prefixo)
        await gravar(atual)
    }
} else if (cmd === 'pack') {
    // pack do PC: o zip passado ou o do manifesto no ar (baixa e decifra)
    const [corpo, assinatura] = await Promise.all([baixar(MANIFESTO), baixar(MANIFESTO+'.sig')])
    if (!corpo || !assinatura || !crypto.verify(null, corpo, publica, Buffer.from(assinatura.toString().trim(),'base64')))
        throw new Error('Manifesto do PC com assinatura inválida')
    const m = JSON.parse(corpo)
    if (process.env.COMMIT_PACK && process.env.COMMIT_PACK !== m.resourcepackCommit)
        throw new Error('Manifesto e checkout do pack divergentes')
    const nomePc = Object.keys(c.trocaPack || {})[0] || 'ASTREA COBBLEMON.zip'
    const nomeCel = (c.trocaPack || {})[nomePc] || 'ASTREA_CELULAR.zip'
    const ent = m.arquivos.find((a) => a.caminho === (m.cofrePack || 'resourcepacks/' + nomePc))
    if (!ent) throw new Error('manifesto sem resourcepacks/' + nomePc)
    const ativar = !!m.cofrePack && process.env.COFRE_CELULAR === '1'
    const minimo = m.arquivos.find(a=>a.caminho==='resourcepacks/'+nomePc)
    if (c.cofrePack && m.cofrePack && !ativar && process.env.COFRE_CELULAR!=='0')
        throw new Error('Defina COFRE_CELULAR=1 ou 0 explicitamente para reverter')
    if (c.cofrePendente?.base===ent.sha256 && m.cofrePack && !process.env.FORCAR) {
        if (!ativar) { log('Mantendo pack leve compatível'); process.exit(0) }
        if (!minimo?.cifrado || !c.cofrePendente.arquivo?.cifrado || c.cofrePendente.arquivo.caminho!==m.cofrePack)
            throw new Error('Transição incompleta')
        porExtra(c,c.cofrePendente.arquivo)
        porExtra(c,{...minimo,caminho:'resourcepacks/'+nomeCel,modo:'sempre'})
        c.cofrePack=m.cofrePack
        c.packBase=ent.sha256
        c.fora=c.fora.filter(x=>x!=='mods/astrea-cofre-')
        delete c.cofrePendente
        await gravar(c)
        process.exit(0)
    }
    if (c.packBase === ent.sha256 && Boolean(c.cofrePack) === ativar && !process.env.FORCAR &&
        (!m.cofrePendente || c.cofrePendente?.base===m.cofrePendente.arquivo.sha256)) { log('pack do celular já é do pack atual'); process.exit(0) }
    if (!/^[\w .-]+\.zip$/.test(nomeCel)) throw new Error('Nome de pack inválido')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'celpack-'))
    const zipPc = path.join(dir, 'pc.zip')
    if (m.cofrePack || m.cofrePendente) {
        if (!process.env.COMMIT_PACK || process.env.COMMIT_PACK !== m.resourcepackCommit)
            throw new Error('Com o cofre, gere o pack leve pela Action do mesmo commit.')
        zipDePasta(path.resolve('../pack'), zipPc, ignorarPack)
        if ((m.cofrePack || m.cofrePendente.arquivo.caminho) !== 'astrea_skins.dat' || lerChaveCofre().equals(lerChave())) throw new Error('Configuração do cofre inválida')
        c.fora = [...new Set([...(c.fora || []), 'astrea_skins.dat'])].filter(x=>x !== 'mods/astrea-cofre-')
    } else if (args[0]) fs.copyFileSync(args[0], zipPc)
    else {
        let b = await baixar(ent.url)
        if (ent.cifrado) b = decifrarBuffer(lerChave(), b)
        fs.writeFileSync(zipPc, b)
    }
    if (!m.cofrePack && sha256(fs.readFileSync(zipPc)) !== ent.sha256) throw new Error('o zip do pack não é o do manifesto')
    const zipCel = path.join(dir, nomeCel)
    fs.copyFileSync(zipPc, zipCel)
    execFileSync(PY, [GERA_PACK, zipCel, '64', '64'], { stdio: 'inherit' })   // reescreve no lugar (original = .orig.zip)
    fs.rmSync(zipCel.replace(/\.zip$/, '.orig.zip'), { force: true })
    delete c.cofrePendente
    if (ativar || m.cofrePendente) {
        const leve = path.join(dir,'leve')
        // Somente o ZIP criado acima a partir do checkout do mesmo commit.
        execFileSync(PY,['-m','zipfile','-e',zipCel,leve])
        const dat = path.join(dir,'astrea_skins.dat')
        const {saida,pedacos,n} = empacotar(lerChaveCofre(),leve,ignorarPack,true)
        if (n<2 || !fs.existsSync(path.join(leve,'assets'))) throw new Error('Pack leve vazio')
        fs.writeFileSync(dat,saida)
        fs.rmSync(leve,{recursive:true})
        const arquivo=extraCifrado('astrea_skins.dat',dat,listaPedacos(saida,pedacos))
        if (ativar) porExtra(c,arquivo)
        else c.cofrePendente={base:m.cofrePendente.arquivo.sha256,arquivo}
    }
    if (ativar) {
        if (!minimo?.cifrado || zipDePasta(path.resolve('../pack'),zipCel,rel=>rel!=='pack.mcmeta')!==1 ||
            sha256(fs.readFileSync(zipCel))!==minimo.sha256) throw new Error('ZIP mínimo divergente')
        porExtra(c,{...minimo,caminho:'resourcepacks/'+nomeCel,modo:'sempre'})
        c.cofrePack=m.cofrePack
    } else {
        if (m.cofrePack || m.cofrePendente) c.fora=[...new Set([...c.fora,'astrea_skins.dat','mods/astrea-cofre-'])]
        c.extras=c.extras.filter(a=>a.caminho!=='astrea_skins.dat')
        delete c.cofrePack
        porExtra(c, extraCifrado('resourcepacks/' + nomeCel, zipCel))
    }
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
