// Roda na GitHub Action do repositório do launcher (eldoria-cobblemon/eldoria-launcher), não no PC do dono.
// Zipa o resourcepack do main da Angela com a mesma regra do publicador, sobe o zip na Release fixa "resourcepack"
// (o pack passou de 100 MB, limite de arquivo dentro do repo; Release aceita até 2 GB e não conta banda do Pages),
// troca SÓ a entrada dele no manifesto, sobe o seq e assina. Se o repo do pack tiver launcher_mods/mods.json, os mods
// também saem de lá (Modrinth por link; os nossos, de launcher_mods/jars/, na Release "mods").
// Java, Fabric, notícias etc. continuam vindo do "npm run publicar" do dono.
//
//   node .github/eldoria/publicar_pack.mjs <pasta do pack> <commit>   -> publica o pack desse commit
//   node .github/eldoria/publicar_pack.mjs --sem-pack                 -> só reassina (teste do segredo/push/Pages)
//   node .github/eldoria/publicar_pack.mjs conferir                   -> espera o Pages servir o manifesto novo
//                                                                        e apaga zips velhos da Release (fica o anterior)
//
// Chave privada: variável ELDORIA_CHAVE_PRIVADA (segredo do repositório). Nunca é impressa nem gravada em disco.
// Pack e mods nossos sobem CIFRADOS (cifra.mjs, chave no segredo ASTREA_CHAVE_CIFRA): o link sozinho não serve, só o launcher abre.
// Fonte deste arquivo: astrea_launcher/publicador/acao/ (o "npm run enviar" copia pra .github/eldoria/).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { zipDePasta, ignorarPack } from './zip.mjs'
import { lerChave, nomeOpaco, cifrarArquivo, campoPedacos } from './cifra.mjs'
import { empacotar as empacotarAcof2, lerChaveCofre, listaPedacos } from './cofre_pack.mjs'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const RAIZ = process.cwd()                       // raiz do repositório do launcher (= publicado/)
const NOME = process.env.ELDORIA_PACK_NOME || 'ASTREA COBBLEMON.zip'
const REPO = process.env.GITHUB_REPOSITORY || 'eldoria-cobblemon/eldoria-launcher'
const TAG = 'resourcepack'                       // Release fixa só com os zips do pack
const TAG_MODS = 'mods'                          // Release fixa com os jars que não estão no Modrinth
const UA = { 'User-Agent': 'eldoria-launcher-action (servidor Astrea)' }
const LIMITE = 1900 * 1048576                    // asset de Release: até 2 GB
// ASTREA_GH_FALSO = script node que finge ser o gh (teste local, nada sobe)
const GH = process.env.ASTREA_GH_FALSO ? [process.execPath, process.env.ASTREA_GH_FALSO] : ['gh']
const gh = (...args) => execFileSync(GH[0], [...GH.slice(1), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

const log = (...a) => console.log(...a)
const hashArquivo = (arq) => crypto.createHash('sha256').update(fs.readFileSync(arq)).digest('hex')
const CHAVE_PUBLICA_B64 = fs.readFileSync(path.join(AQUI, 'chave_publica.txt'), 'utf8').trim()
const publica = crypto.createPublicKey({ key: Buffer.from(CHAVE_PUBLICA_B64, 'base64'), format: 'der', type: 'spki' })

function lerManifesto() {
    const corpo = fs.readFileSync(path.join(RAIZ, 'manifest.json'))
    const sig = fs.readFileSync(path.join(RAIZ, 'manifest.json.sig'), 'utf8').trim()
    // Só assina por cima de um manifesto que já é nosso.
    if (!crypto.verify(null, corpo, publica, Buffer.from(sig, 'base64'))) throw new Error('manifest.json atual com assinatura inválida. Nada foi publicado.')
    return JSON.parse(corpo.toString('utf8'))
}

let _chaveCifra = null
const chaveCifra = () => (_chaveCifra ??= lerChave())

function carregarChave() {
    const pem = process.env.ELDORIA_CHAVE_PRIVADA
    if (!pem) throw new Error('Falta o segredo ELDORIA_CHAVE_PRIVADA no repositório.')
    const privada = crypto.createPrivateKey(pem)
    const par = crypto.createPublicKey(privada).export({ type: 'spki', format: 'der' }).toString('base64')
    if (par !== CHAVE_PUBLICA_B64) throw new Error('O segredo ELDORIA_CHAVE_PRIVADA não é par da chave pública do launcher.')
    return privada
}

// Apaga um arquivo hospedado e as pastas que ficarem vazias (um por um, nada recursivo).
function removerHospedado(rel) {
    let abs = path.join(RAIZ, ...rel.split('/'))
    if (!fs.existsSync(abs)) return
    fs.unlinkSync(abs)
    for (let i = 0; i < 2; i++) {
        abs = path.dirname(abs)
        if (fs.readdirSync(abs).length) break
        fs.rmdirSync(abs)
    }
}

function garantirRelease(tag, titulo, notas) {
    try { gh('release', 'view', tag, '--repo', REPO, '--json', 'tagName') } catch {
        gh('release', 'create', tag, '--repo', REPO, '--latest=false', '--title', titulo, '--notes', notas)
    }
}

// Mods = launcher_mods/mods.json do repo do pack: [{ arquivo, sha1, sha256, size }]. Jar em launcher_mods/jars/ é
// hospedado por nós (Release "mods"); o resto tem que existir no Modrinth (procurado pelo sha1, conferido pelo sha256).
async function publicarMods(m, pastaRepo) {
    const dir = path.join(pastaRepo, 'launcher_mods')
    const lista = JSON.parse(fs.readFileSync(path.join(dir, 'mods.json'), 'utf8'))
    if (!Array.isArray(lista) || lista.length === 0) throw new Error('launcher_mods/mods.json vazio ou inválido')
    const atuais = new Map(m.arquivos.filter((a) => a.caminho.startsWith('mods/')).map((a) => [a.caminho, a]))
    const vistos = new Set()
    const novos = []
    const faltaModrinth = []
    for (const x of lista) {
        if (typeof x.arquivo !== 'string' || !/^[^/\\]+\.jar$/i.test(x.arquivo) || x.arquivo.startsWith('.')) throw new Error('Nome de mod inválido: ' + x.arquivo)
        if (!/^[0-9a-f]{64}$/.test(x.sha256 || '') || !/^[0-9a-f]{40}$/.test(x.sha1 || '')) throw new Error('Hash inválido: ' + x.arquivo)
        if (vistos.has(x.arquivo.toLowerCase())) throw new Error('Mod repetido: ' + x.arquivo)
        vistos.add(x.arquivo.toLowerCase())
        const caminho = 'mods/' + x.arquivo
        const jar = path.join(dir, 'jars', x.arquivo)
        const atual = atuais.get(caminho)
        if (fs.existsSync(jar)) {
            const sha256 = hashArquivo(jar)
            if (sha256 !== x.sha256) throw new Error(`launcher_mods/jars/${x.arquivo} não bate com o mods.json (rode o atualizar.mjs)`)
            if (atual?.sha256 === sha256 && atual.cifrado) { novos.push(atual); continue }
            garantirRelease(TAG_MODS, 'Mods (automático)', 'Arquivos do launcher, publicados pela GitHub Action. Não é o instalador.')
            const asset = `m-${nomeOpaco(chaveCifra(), sha256)}.bin`
            const tmp = path.join(os.tmpdir(), asset)
            const info = cifrarArquivo(chaveCifra(), jar, tmp)
            gh('release', 'upload', TAG_MODS, tmp, '--repo', REPO, '--clobber')
            fs.unlinkSync(tmp)
            novos.push({ caminho, url: `https://github.com/${REPO}/releases/download/${TAG_MODS}/${asset}`, sha256, size: info.size, modo: 'sempre', cifrado: info.cifrado })
            log(`  mod nosso novo: ${x.arquivo}`)
        } else if (atual?.sha256 === x.sha256 && atual.url.startsWith('https://cdn.modrinth.com/')) {
            novos.push(atual)
        } else {
            const e = { caminho, sha1: x.sha1, sha256: x.sha256 }
            novos.push(e)
            faltaModrinth.push(e)
        }
    }
    if (faltaModrinth.length) {
        const r = await fetch('https://api.modrinth.com/v2/version_files', {
            method: 'POST', headers: { ...UA, 'Content-Type': 'application/json' },
            body: JSON.stringify({ hashes: faltaModrinth.map((e) => e.sha1), algorithm: 'sha1' })
        })
        if (!r.ok) throw new Error(`Modrinth respondeu HTTP ${r.status}`)
        const achados = await r.json()
        for (const e of faltaModrinth) {
            const f = achados[e.sha1]?.files.find((y) => y.hashes.sha1 === e.sha1)
            if (!f || !f.url.startsWith('https://cdn.modrinth.com/')) throw new Error(`${e.caminho} não está no Modrinth: coloque o jar em launcher_mods/jars/`)
            const b = Buffer.from(await (await fetch(f.url, { headers: UA })).arrayBuffer())
            if (crypto.createHash('sha256').update(b).digest('hex') !== e.sha256) throw new Error(`${e.caminho}: o jar do Modrinth não bate com o sha256 do mods.json`)
            e.url = f.url
            e.size = b.length
            e.modo = 'sempre'
            delete e.sha1
            log(`  mod do Modrinth novo: ${e.caminho.slice(5)}`)
        }
    }
    for (const c of atuais.keys()) if (!novos.some((e) => e.caminho === c)) log(`  mod removido: ${c.slice(5)}`)
    novos.sort((a, b) => (a.caminho < b.caminho ? -1 : a.caminho > b.caminho ? 1 : 0))
    m.arquivos = [...novos, ...m.arquivos.filter((a) => !a.caminho.startsWith('mods/'))]
    m.modsDaAcao = true
    log(`Mods: ${novos.length} (${novos.filter((e) => e.url.startsWith('https://cdn.modrinth.com/')).length} do Modrinth)`)
}

// Arquivo do Pages (arquivos/) que nenhuma entrada usa mais sai do repositório.
function limparPages(m) {
    const usados = [...m.arquivos, ...(m.noticias || []).map((n) => n.imagem).filter(Boolean)].map((a) => decodeURIComponent(a.url))
    const andar = (rel) => {
        const abs = path.join(RAIZ, ...rel.split('/'))
        if (!fs.existsSync(abs)) return
        for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
            const r = rel + '/' + e.name
            if (e.isDirectory()) andar(r)
            else if (!usados.some((u) => u.endsWith('/' + r))) { removerHospedado(r); log(`  ${r} saiu do Pages`) }
        }
    }
    andar('arquivos')
}


const DAT = 'astrea_skins.dat'

function exigirMods(nomes) {
    for (const [mod, padrao] of [
        ['cofre', /^astrea-cofre-(?:0\.2\.0|0\.3\.[0-6]|launcher-0\.3\.[789])\.jar$/],
        ['portao', /^astrea-portao-(?:0\.2\.1|launcher-0\.2\.2)\.jar$/]
    ]) {
        const encontrados = nomes.filter(n => n.startsWith('astrea-' + mod + '-'))
        if (encontrados.length !== 1 || !padrao.test(encontrados[0]))
            throw new Error('Cofre requer exatamente um JAR compatível de ' + mod)
    }
}

async function empacotarCofre(m, pastaPack) {
    const chave = lerChaveCofre()
    if (chave.equals(chaveCifra())) throw new Error('Chave do cofre deve ser independente da chave de distribuição')
    const { saida, pedacos, n, identidade } = empacotarAcof2(chave, pastaPack, ignorarPack, true)
    if (n < 2 || !fs.existsSync(path.join(pastaPack, 'assets')) || saida.length > LIMITE)
        throw new Error('Pack vazio ou acima do limite da Release')
    log('Cofre: ' + n + ' arquivos, ' + (saida.length / 1048576).toFixed(1) + ' MB')
    const ja = m.arquivos.find(a => a.caminho === DAT)
    if (ja?.cifrado && m.cofreId === identidade) {
        ja.modo = 'sempre'
        log('Cofre sem alterações')
    } else {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'astrea-cofre-'))
        try {
            const dat = path.join(tmp, DAT)
            fs.writeFileSync(dat, saida)
            const sha256 = crypto.createHash('sha256').update(saida).digest('hex')
            const asset = 'c-' + nomeOpaco(chaveCifra(), sha256) + '.bin'
            const arquivo = path.join(tmp, asset)
            const info = cifrarArquivo(chaveCifra(), dat, arquivo)
            garantirRelease(TAG, 'Resourcepack (automático)', 'Arquivos do launcher')
            gh('release', 'upload', TAG, arquivo, '--repo', REPO, '--clobber')
            const url = `https://github.com/${REPO}/releases/download/${TAG}/${asset}`
            m.arquivos = m.arquivos.filter(a => a.caminho !== DAT)
            m.arquivos.push({ caminho: DAT, url, sha256, size: saida.length, modo: 'sempre', cifrado: info.cifrado,
                pedacos: campoPedacos(arquivo, listaPedacos(saida, pedacos)) })
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true })
        }
    }
    m.cofrePack = DAT
    m.cofreId = identidade
}

async function publicar(pastaPack, commit, soMods) {
    const m = lerManifesto()
    const privada = carregarChave()

    // 22/12/2026: só os jars. Pack, cofre e resourcepackCommit ficam como estão (a rodada automática publica o pack depois).
    if (soMods) {
        if (m.cofrePack || m.cofrePendente)
            exigirMods(JSON.parse(fs.readFileSync(path.join(soMods, 'launcher_mods', 'mods.json'), 'utf8')).map((x) => x.arquivo))
        await publicarMods(m, soMods)
    }

    const modo = process.env.COFRE_PACK
    const cofre = modo === '1'
    const preparar = modo === 'preparar'
    if (pastaPack) {
        if ((modo && !['0', '1','preparar'].includes(modo)) || (m.cofrePack && (!modo || preparar)) ||
            (m.cofrePendente && !modo))
            throw new Error('Defina COFRE_PACK=1 ou, para voltar ao ZIP completo, COFRE_PACK=0')
        if (cofre || preparar) {
            const lista = path.join(pastaPack, 'launcher_mods', 'mods.json')
            exigirMods(fs.existsSync(lista)
                ? JSON.parse(fs.readFileSync(lista, 'utf8')).map(x => x.arquivo)
                : m.arquivos.filter(a => a.caminho.startsWith('mods/')).map(a => a.caminho.slice(5)))
            if (m.cofrePendente) {
                m.arquivos = [...m.arquivos.filter(a=>a.caminho!==DAT),m.cofrePendente.arquivo]
                m.cofreId = m.cofrePendente.id
                delete m.cofrePendente
            }
            await empacotarCofre(m, pastaPack)
            if (preparar) {
                m.cofrePendente = {arquivo:m.arquivos.find(a=>a.caminho===DAT),id:m.cofreId}
                m.arquivos=m.arquivos.filter(a=>a.caminho!==DAT)
                delete m.cofrePack
                delete m.cofreId
            }
        } else {
            delete m.cofrePendente
            m.arquivos = m.arquivos.filter(a => a.caminho !== DAT)
            delete m.cofrePack
            delete m.cofreId
        }
        // Servidor virou Astrea (13/10/2026): o pack passou a se chamar ASTREA COBBLEMON.zip.
        // Renomeia a entrada antiga do manifesto e as listas de packs ativos (nome antigo em pedaços pro conversor não trocar).
        const VELHO = 'ELD' + 'ORIA COBBLEMON.zip'
        if (NOME !== VELHO) {
            const v = m.arquivos.find((a) => a.caminho === 'resourcepacks/' + VELHO)
            if (v && !m.arquivos.some((a) => a.caminho === 'resourcepacks/' + NOME)) v.caminho = 'resourcepacks/' + NOME
            if (Array.isArray(m.resourcepacksAtivos)) m.resourcepacksAtivos = m.resourcepacksAtivos.map((x) => (x === VELHO ? NOME : x))
            if (Array.isArray(m.resourcepacksOrdem)) m.resourcepacksOrdem = m.resourcepacksOrdem.map((x) => (x === 'file/' + VELHO ? 'file/' + NOME : x))
        }
        const i = m.arquivos.findIndex((a) => a.caminho === 'resourcepacks/' + NOME)
        if (i < 0) throw new Error(`O manifesto não tem resourcepacks/${NOME}`)
        const antigo = m.arquivos[i]
        const tmp = path.join(os.tmpdir(), 'pack.zip')
        // Mantém o nome e a posição usados pelo launcher e pela troca de pack do Android.
        // O menu já vem no JAR de equipamentos. Nenhuma textura ou modelo entra neste ZIP.
        // RenderType.eyes soma RGB mesmo com alfa zero. Preservar integralmente os PNGs.
        const n = cofre ? zipDePasta(pastaPack, tmp, rel => rel !== 'pack.mcmeta')
            : zipDePasta(pastaPack, tmp, ignorarPack)
        if (cofre && n !== 1) throw new Error('ZIP de compatibilidade inválido')
        const sha256 = hashArquivo(tmp)
        const size = fs.statSync(tmp).size
        log(`${NOME}: ${n} arquivos, ${(size / 1048576).toFixed(1)} MB, commit ${commit.slice(0, 7)}`)
        if (size > LIMITE) throw new Error(`O pack zipado tem ${(size / 1048576).toFixed(1)} MB, acima do limite da Release.`)

        if (sha256 === antigo.sha256 && antigo.cifrado) {
            log('  conteúdo igual ao já publicado (só registra o commit)')
        } else {
            // nome opaco e cifrado; no PC do jogador continua "ASTREA COBBLEMON.zip"
            const asset = `p-${nomeOpaco(chaveCifra(), sha256)}.bin`
            const comNome = path.join(os.tmpdir(), asset)
            const info = cifrarArquivo(chaveCifra(), tmp, comNome)
            garantirRelease(TAG, 'Resourcepack (automático)', 'Arquivos do launcher publicados pela GitHub Action. Não é o instalador: baixe o launcher na Release mais recente.')
            gh('release', 'upload', TAG, comNome, '--repo', REPO, '--clobber')
            fs.unlinkSync(comNome)
            // zip antigo hospedado no Pages (antes da Release) sai do repositório
            const corte = antigo.url.indexOf('/arquivos/')
            if (corte >= 0 && !m.arquivos.some((a, j) => j !== i && a.url === antigo.url)) removerHospedado(decodeURIComponent(antigo.url.slice(corte + 1)))
            m.arquivos[i] = { ...antigo, url: `https://github.com/${REPO}/releases/download/${TAG}/${asset}`, sha256, size, cifrado: info.cifrado }
            log(`  na Release: ${asset}`)
        }
        m.arquivos[i].modo = 'sempre'
        fs.unlinkSync(tmp)
    }

    if (pastaPack) {
        m.resourcepackCommit = commit
        if (fs.existsSync(path.join(pastaPack, 'launcher_mods', 'mods.json'))) await publicarMods(m, pastaPack)
        limparPages(m)
    }

    m.seq += 1
    m.publicadoEm = new Date().toISOString()
    const corpo = Buffer.from(JSON.stringify(m, null, 1), 'utf8')
    const assinatura = crypto.sign(null, corpo, privada).toString('base64')
    if (!crypto.verify(null, corpo, publica, Buffer.from(assinatura, 'base64'))) throw new Error('Falha ao conferir a assinatura')
    fs.writeFileSync(path.join(RAIZ, 'manifest.json.sig'), assinatura)
    fs.writeFileSync(path.join(RAIZ, 'manifest.json'), corpo)
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `seq=${m.seq}\n`)
    log(`Publicação #${m.seq} assinada.`)
}

// Espera o GitHub Pages servir o manifesto novo e confere a assinatura e o pack no ar.
async function conferir() {
    const m = JSON.parse(fs.readFileSync(path.join(RAIZ, 'manifest.json'), 'utf8'))
    const packs = ['resourcepacks/' + NOME, ...(m.cofrePack ? [DAT] : [])].map(caminho => {
        const a = m.arquivos.find(x => x.caminho === caminho)
        if (!a) throw new Error('Manifesto incompleto: ' + caminho)
        return a
    })
    if (m.cofrePendente) packs.push(m.cofrePendente.arquivo)
    const [dono, nome] = REPO.split('/')
    const base = `https://${dono.toLowerCase()}.github.io/${nome}/`
    const baixar = async (url) => { const r = await fetch(url + '?v=' + Date.now(), { cache: 'no-store' }); if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`); return Buffer.from(await r.arrayBuffer()) }
    const local = fs.readFileSync(path.join(RAIZ, 'manifest.json'))
    let noAr = null
    for (let i = 0; i < 60; i++) {
        try { noAr = await baixar(base + 'manifest.json') } catch { noAr = null }
        if (noAr && noAr.equals(local)) break
        await new Promise((r) => setTimeout(r, 5000))
    }
    if (!noAr || !noAr.equals(local)) throw new Error('O GitHub Pages não publicou o manifesto novo em 5 minutos.')
    const sig = await baixar(base + 'manifest.json.sig')
    if (!sig.equals(fs.readFileSync(path.join(RAIZ, 'manifest.json.sig')))) throw new Error('Assinatura no ar diferente da publicada')
    const noArOk = (b, a) => crypto.createHash('sha256').update(b).digest('hex') === (a.cifrado ? a.cifrado.sha256 : a.sha256)
    for (const pack of packs) {
        if (!noArOk(await baixar(pack.url), pack)) throw new Error('Pack no ar diferente do manifesto: ' + pack.caminho)
    }
    for (const a of m.arquivos.filter((x) => x.caminho.startsWith('mods/') && x.url.startsWith(`https://github.com/${REPO}/`))) {
        if (!noArOk(await baixar(a.url), a)) throw new Error('Mod no ar diferente do manifesto: ' + a.caminho)
    }
    log(`OK no ar: publicação #${m.seq}, ${NOME} e mods nossos conferidos.`)

    // Preserva os arquivos anteriores durante a migração e a janela de reversão.
    if (m.cofrePack || m.cofrePendente || process.env.COFRE_PACK === '0') return
    // Release "mods": sai o jar que o manifesto não usa mais.
    let assetsMods = []
    try { assetsMods = JSON.parse(gh('release', 'view', TAG_MODS, '--repo', REPO, '--json', 'assets')).assets } catch { /* ainda não existe */ }
    const urls = new Set(m.arquivos.map((a) => a.url))
    for (const a of assetsMods) {
        if (urls.has(`https://github.com/${REPO}/releases/download/${TAG_MODS}/${encodeURIComponent(a.name)}`) ||
            urls.has(`https://github.com/${REPO}/releases/download/${TAG_MODS}/${a.name}`)) continue
        gh('release', 'delete-asset', TAG_MODS, a.name, '--repo', REPO, '--yes')
        log(`  jar velho apagado da Release mods: ${a.name}`)
    }

    // Limpeza da Release: fica o zip atual e o anterior (jogador no meio do download ainda termina), mas só se o
    // anterior também for cifrado (.bin): zip em claro de antes da cifra sai na hora.
    let assets = []
    try { assets = JSON.parse(gh('release', 'view', TAG, '--repo', REPO, '--json', 'assets')).assets } catch { /* Release ainda não existe */ }
    assets.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    const atuais = new Set(packs.map(p => path.basename(new URL(p.url).pathname)))
    const anteriores = new Set()
    for (const a of assets) {
        if (atuais.has(a.name)) continue
        const tipo = a.name.startsWith('c-') ? 'dat' : 'zip'
        if (!anteriores.has(tipo) && a.name.endsWith('.bin')) { anteriores.add(tipo); continue }
        gh('release', 'delete-asset', TAG, a.name, '--repo', REPO, '--yes')
        log(`  zip velho apagado da Release: ${a.name}`)
    }
}

const args = process.argv.slice(2)
try {
    if (args[0] === 'conferir') await conferir()
    else if (args[0] === '--sem-pack') await publicar(null, null)
    else if (args[0] === '--so-mods') {
        if (!args[1] || !fs.existsSync(path.join(args[1], 'launcher_mods', 'mods.json'))) throw new Error('Falta launcher_mods/mods.json em ' + args[1])
        await publicar(null, null, args[1])
    }
    else {
        const [pasta, commit] = args
        if (!pasta || !fs.existsSync(path.join(pasta, 'pack.mcmeta'))) throw new Error('Pasta do pack inválida (sem pack.mcmeta): ' + pasta)
        if (!/^[0-9a-f]{40}$/.test(commit || '')) throw new Error('Commit inválido: ' + commit)
        await publicar(pasta, commit)
    }
} catch (e) {
    console.error('::error::' + e.message)
    process.exit(1)
}
