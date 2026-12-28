// Biblioteca: Google Drive is the library, the phone keeps what the owner picks.
// Reads Drive through a read-only rclone remote; nothing here can change Drive.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const REMOTO = process.env.NASPRO_REMOTO || 'musica:SERVIDOR';
const LOCAL = process.env.NASPRO_LOCAL || '/storage/emulated/0/NASPro/SERVIDOR';
const ESTADO = process.env.NASPRO_ESTADO || path.join(__dirname, 'biblioteca.json');
const TIPOS = {
  musica: { drive: 'MUSICAS PLAYER', local: 'Músicas', titulo: 'Músicas', um: 'música', varios: 'músicas', midia: /\.(flac|mp3|m4a|ogg|opus|wav|aac)$/i },
  filme: { drive: 'FIILMES', local: 'Filmes', titulo: 'Filmes', um: 'vídeo', varios: 'vídeos', midia: /\.(mp4|mkv|webm|avi|mov|m4v)$/i },
  foto: { drive: 'IMAGEM', local: 'Fotos', titulo: 'Fotos', um: 'foto', varios: 'fotos', midia: /\.(jpe?g|png|gif|webp|heic)$/i },
};
const ICONES = {
  musica: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  filme: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5v5l5-2.5z"/>',
  foto: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m4 18 5-4 3 2 4-4 4 4"/>',
};
const desenho = (tipo) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONES[tipo]}</svg>`;
const MINIATURAS = process.env.NASPRO_MINIATURAS || path.join(__dirname, 'miniaturas');
const achar = (c, chave) => Object.keys(TIPOS).map((t) => c[t].get(chave)).find(Boolean);
const CODIFICA = 'Slash,InvalidUtf8,Dot,Colon,Question,Asterisk,Pipe,LtGt,DoubleQuote,BackSlash';
const TROCAS = { ':': '：', '?': '？', '*': '＊', '|': '｜', '<': '＜', '>': '＞', '"': '＂', '\\': '＼' };
const FOLGA = 2 * 1024 ** 3; // never fill the phone

const nomeLocal = (rel) => rel.replace(/[:?*|<>"\\]/g, (c) => TROCAS[c]);
const caminho = (tipo, rel) => {
  const raiz = path.join(LOCAL, TIPOS[tipo].local);
  const alvo = path.join(raiz, nomeLocal(rel));
  if (!alvo.startsWith(raiz + path.sep)) throw new Error('caminho fora da pasta');
  return alvo;
};
const existe = (tipo, rel) => fs.existsSync(caminho(tipo, rel));
const varrer = (dir) => {
  let lista = [];
  try { lista = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; }
  return lista.flatMap((e) => (e.isDirectory() ? varrer(path.join(dir, e.name)) : [path.join(dir, e.name)]));
};

const rclone = (args) => new Promise((ok, falha) => {
  execFile('rclone', args, { maxBuffer: 64 * 1024 * 1024, timeout: 6 * 3600 * 1000 }, (erro, saida, err) => (erro ? falha(new Error(String(err || erro).trim().split('\n').pop())) : ok(saida)));
});
let listar = async (tipo) => {
  const raiz = `${REMOTO}/${TIPOS[tipo].drive}`;
  const [pastas, arquivos] = await Promise.all([
    rclone(['lsjson', '--dirs-only', raiz]),
    rclone(['lsjson', '-R', '--files-only', '--hash', raiz]),
  ]);
  return { pastas: JSON.parse(pastas), arquivos: JSON.parse(arquivos) };
};

// catalog: { musica: Map(key -> item), filme: ... }
let guardado = null;
let quando = 0;
async function catalogo(novo) {
  if (!novo && guardado && Date.now() - quando < 120000) return guardado;
  const c = {};
  for (const tipo of Object.keys(TIPOS)) {
    const { pastas, arquivos } = await listar(tipo);
    const itens = new Map();
    const ids = new Map(pastas.map((p) => [p.Path, p.ID || p.Path]));
    for (const a of arquivos) {
      const corte = a.Path.indexOf('/');
      const pasta = corte < 0 ? '' : a.Path.slice(0, corte);
      const chave = pasta ? ids.get(pasta) || pasta : `avulsos-${tipo}`;
      if (!itens.has(chave)) itens.set(chave, { chave, tipo, pasta, nome: pasta || 'Arquivos soltos', arquivos: [] });
      itens.get(chave).arquivos.push({ id: a.ID || a.Path, rel: a.Path, tam: Math.max(a.Size, 0), md5: a.Hashes?.md5 || String(a.Size) });
    }
    c[tipo] = itens;
  }
  guardado = c;
  quando = Date.now();
  return c;
}

const ler = () => { try { return JSON.parse(fs.readFileSync(ESTADO, 'utf8')); } catch (e) { return null; } };
const gravar = (e) => { fs.writeFileSync(`${ESTADO}.novo`, JSON.stringify(e)); fs.renameSync(`${ESTADO}.novo`, ESTADO); };
const manifesto = (item) => Object.fromEntries(item.arquivos.map((a) => [a.id, { rel: a.rel, md5: a.md5 }]));

// First run: whatever is already on the phone and in Drive counts as picked. Nothing is downloaded.
function adotar(c) {
  const e = { itens: {} };
  for (const tipo of Object.keys(TIPOS)) {
    for (const item of c[tipo].values()) {
      if (item.arquivos.some((a) => existe(tipo, a.rel))) e.itens[item.chave] = { tipo, arquivos: manifesto(item) };
    }
  }
  return e;
}

const avisarAndroid = (f) => execFile('termux-media-scan', ['-r', f], () => {});
function podar(tipo, arquivo) {
  const raiz = path.join(LOCAL, TIPOS[tipo].local);
  const capa = path.basename(arquivo, path.extname(arquivo));
  for (let d = path.dirname(arquivo); d.startsWith(raiz + path.sep); d = path.dirname(d)) {
    const resto = fs.readdirSync(d);
    if (resto.some((n) => !/^(cover|capa-anterior)\.jpg$/i.test(n) && n !== `${capa}.jpg` && n !== `${path.basename(d)}.jpg`)) return;
    fs.rmSync(d, { recursive: true, force: true });
  }
}

const fila = []; // keys waiting for download
let baixando = null;
let aviso = '';
let ocupado = Promise.resolve();
// one change at a time, so two requests never write the state together
const emOrdem = (f) => { const p = ocupado.then(f); ocupado = p.catch(() => {}); return p; };

async function transferir(tipo, rels) {
  if (!rels.length) return;
  const lista = `${ESTADO}.lista`;
  fs.writeFileSync(lista, `${[...new Set(rels)].join('\n')}\n`);
  const destino = path.join(LOCAL, TIPOS[tipo].local);
  await rclone(['copy', '--files-from-raw', lista, `${REMOTO}/${TIPOS[tipo].drive}`, destino, '--local-encoding', CODIFICA, '--retries', '3', '--transfers', '2']);
  avisarAndroid(destino);
}

const livre = () => { const s = fs.statfsSync(LOCAL); return s.bavail * s.bsize; };
const falta = (item) => item.arquivos.filter((a) => !existe(item.tipo, a.rel));

// Follow Drive for what was picked: renames, moves, removals and new files.
function seguir() {
  return emOrdem(async () => {
    const c = await catalogo(true);
    let e = ler();
    if (!e) { gravar(adotar(c)); return; }
    for (const tipo of Object.keys(TIPOS)) {
      const porId = new Map();
      const rels = new Set();
      for (const item of c[tipo].values()) for (const a of item.arquivos) { porId.set(a.id, a); rels.add(a.rel); }
      const meus = Object.entries(e.itens).filter(([, v]) => v.tipo === tipo);
      const todos = meus.flatMap(([, v]) => Object.keys(v.arquivos));
      const sumidos = todos.filter((id) => !porId.has(id));
      // an empty or half read Drive must never wipe the phone
      if (sumidos.length > 5 && sumidos.length > todos.length / 2) {
        aviso = `O Drive mostrou ${sumidos.length} arquivos a menos em ${TIPOS[tipo].titulo}. Nada foi apagado do celular.`;
        continue;
      }
      const baixar = [];
      const esvaziados = []; // old places, tidied only after every file has moved
      for (const [chave, v] of meus) {
        for (const [id, antigo] of Object.entries(v.arquivos)) {
          const agora = porId.get(id);
          const local = caminho(tipo, antigo.rel);
          if (!agora) {
            if (!rels.has(antigo.rel) && fs.existsSync(local)) { fs.rmSync(local); esvaziados.push(local); avisarAndroid(local); }
            delete v.arquivos[id];
            continue;
          }
          if (agora.rel !== antigo.rel && fs.existsSync(local)) {
            const para = caminho(tipo, agora.rel);
            fs.mkdirSync(path.dirname(para), { recursive: true });
            if (!fs.existsSync(para)) { fs.renameSync(local, para); esvaziados.push(local); avisarAndroid(local); avisarAndroid(para); }
          }
          if (agora.md5 !== antigo.md5 && existe(tipo, agora.rel)) { fs.rmSync(caminho(tipo, agora.rel)); baixar.push(agora.rel); }
          v.arquivos[id] = { rel: agora.rel, md5: agora.md5 };
        }
        const item = c[tipo].get(chave);
        if (!item) { if (!Object.keys(v.arquivos).length) delete e.itens[chave]; continue; }
        // new in Drive; a file the owner deleted on the phone stays in the list and is not fetched again
        for (const a of item.arquivos) {
          if (v.arquivos[a.id]) continue;
          if (!existe(tipo, a.rel)) {
            if (a.tam + FOLGA > livre()) { aviso = 'Sem espaço para as novidades do Drive.'; continue; }
            baixar.push(a.rel);
          }
          v.arquivos[a.id] = { rel: a.rel, md5: a.md5 };
        }
      }
      for (const f of esvaziados) if (fs.existsSync(path.dirname(f))) podar(tipo, f);
      await transferir(tipo, baixar);
    }
    gravar(e);
  }).catch((erro) => { console.error('[biblioteca]', erro.message); });
}

async function proximo() {
  if (baixando || !fila.length) return;
  baixando = fila.shift();
  const [chave, id] = baixando.split('|');
  try {
    await emOrdem(async () => {
      const c = await catalogo();
      const item = achar(c, chave);
      if (!item) throw new Error('Esse item saiu do Drive.');
      // one file brings the folder's pictures too, so the cover shows
      const faltam = falta(item).filter((a) => !id || a.id === id || /\.(jpe?g|png)$/i.test(a.rel));
      if (faltam.reduce((s, a) => s + a.tam, 0) + FOLGA > livre()) throw new Error(`Sem espaço para ${item.nome}.`);
      const e = ler() || adotar(c);
      await transferir(item.tipo, faltam.map((a) => a.rel));
      e.itens[item.chave] = { tipo: item.tipo, arquivos: manifesto(item) };
      gravar(e);
      aviso = '';
    });
  } catch (erro) {
    aviso = `Não consegui baixar: ${erro.message}`;
    console.error('[biblioteca]', erro.message);
  }
  baixando = null;
  proximo();
}

// Files in the item folder that exist only on the phone. Covers made by the NASPro do not count.
function soNoCelular(item) {
  const t = TIPOS[item.tipo];
  if (!item.pasta) return [];
  const drive = new Map(item.arquivos.map((a) => [caminho(item.tipo, a.rel), a.tam]));
  const arquivos = varrer(caminho(item.tipo, item.pasta));
  const videos = new Set(arquivos.filter((f) => t.midia.test(f)).map((f) => f.slice(0, -path.extname(f).length)));
  return arquivos.filter((f) => {
    const nome = path.basename(f);
    if (/^(cover|capa-anterior)\.jpg$/i.test(nome) || (/\.jpg$/i.test(nome) && videos.has(f.slice(0, -4)))) return false;
    if (item.tipo === 'filme' && t.midia.test(f) && drive.has(f)) return fs.statSync(f).size !== drive.get(f);
    return !drive.has(f) && !/^\./.test(nome) && !/\.(partial|txt|nfo)$/i.test(nome);
  });
}

function tirar(chave, id) {
  return emOrdem(async () => {
    const c = await catalogo(true);
    const item = achar(c, chave);
    if (!item) return;
    if (id) {
      const a = item.arquivos.find((x) => x.id === id);
      if (!a || !existe(item.tipo, a.rel)) return;
      const local = caminho(item.tipo, a.rel);
      if (item.tipo === 'filme' && fs.statSync(local).size !== a.tam) { aviso = `Não tirei ${path.basename(local)}: no celular está diferente do Drive.`; return; }
      const e = ler() || adotar(c);
      e.itens[item.chave] = e.itens[item.chave] || { tipo: item.tipo, arquivos: manifesto(item) };
      fs.rmSync(local);
      gravar(e);
      podar(item.tipo, local);
      avisarAndroid(local);
      aviso = '';
      return;
    }
    const extra = soNoCelular(item);
    if (extra.length) { aviso = `Não tirei ${item.nome}: ${extra.length} arquivo(s) só existem no celular (ex.: ${path.basename(extra[0])}). Envie ao Drive antes.`; return; }
    const e = ler() || adotar(c);
    if (item.pasta) fs.rmSync(caminho(item.tipo, item.pasta), { recursive: true, force: true });
    else for (const a of item.arquivos) fs.rmSync(caminho(item.tipo, a.rel), { force: true });
    delete e.itens[chave];
    gravar(e);
    // let the film covers be written again if it comes back
    const postas = path.join(__dirname, 'capas-postas.txt');
    if (item.pasta && fs.existsSync(postas)) {
      const resto = fs.readFileSync(postas, 'utf8').split('\n').filter((l) => !l.includes(`/${nomeLocal(item.pasta)}/`));
      fs.writeFileSync(postas, resto.join('\n'));
    }
    avisarAndroid(path.join(LOCAL, TIPOS[item.tipo].local));
    aviso = '';
  });
}

const imagem = /\.(jpe?g|png|webp)$/i;
async function miniatura(chave) {
  const item = achar(await catalogo(), chave);
  if (!item) return null;
  fs.mkdirSync(MINIATURAS, { recursive: true });
  const pronta = path.join(MINIATURAS, `${String(chave).replace(/[^\w-]/g, '_')}.jpg`);
  if (fs.existsSync(pronta)) return pronta;
  const preferida = (lista) => lista.find((f) => /(^|\/)(cover|folder|front)\.(jpe?g|png)$/i.test(f)) || lista.find((f) => path.basename(f, path.extname(f)) === item.pasta) || lista[0];
  let fonte = item.pasta ? preferida(varrer(caminho(item.tipo, item.pasta)).filter((f) => imagem.test(f)).sort()) : null;
  const info = path.join(__dirname, 'info', `${nomeLocal(item.pasta)}.jpg`);
  if (!fonte && item.pasta && fs.existsSync(info)) fonte = info;
  let tmp = null;
  if (!fonte) {
    const rel = preferida(item.arquivos.map((a) => a.rel).filter((r) => imagem.test(r)).sort());
    if (!rel) return null;
    tmp = `${pronta}.original`;
    await rclone(['copyto', `${REMOTO}/${TIPOS[item.tipo].drive}/${rel}`, tmp]);
    fonte = tmp;
  }
  await new Promise((ok) => execFile('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', '-i', fonte, '-vf', 'scale=160:-2', '-frames:v', '1', pronta], { timeout: 60000 }, ok));
  if (tmp) fs.rmSync(tmp, { force: true });
  return fs.existsSync(pronta) ? pronta : null;
}

const tamanho = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1).replace('.', ',')} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`);

const CSS = `<style>
.itens{list-style:none;background:var(--papel);border-radius:22px;padding:4px 18px;margin-top:10px}
.itens>li{padding:14px 0}
.itens>li+li,.arquivos li{border-top:1px solid var(--linha)}
.linha,.arquivos li{display:flex;flex-wrap:wrap;align-items:center;gap:10px;justify-content:space-between}
.linha .texto{flex:1 1 140px;min-width:0}
.mini{flex:none;width:52px;height:52px;border-radius:10px;background:var(--linha);display:flex;align-items:center;justify-content:center;overflow:hidden;position:relative}
.mini.alta{height:76px}
.mini svg{width:24px;height:24px;color:var(--suave)}
.mini img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.abas{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:18px}
.abas a{display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 4px;border-radius:18px;border:2px solid var(--linha);font-weight:800;font-size:15px}
.abas a svg{width:28px;height:28px}
.abas a[aria-current]{background:var(--tinta);border-color:var(--tinta);color:var(--parede)}
.itens b{display:block;line-height:1.3;overflow-wrap:anywhere}
.itens .texto span{display:block;font-size:15px;color:var(--suave)}
.itens form{margin:0}
.itens button{font:inherit;font-weight:800;font-size:16px;padding:10px 20px;border-radius:99px;border:2px solid var(--linha);background:none;color:inherit;cursor:pointer}
.itens button.baixar{background:var(--tinta);border-color:var(--tinta);color:var(--parede)}
.itens summary{cursor:pointer;font-weight:700;font-size:15px;padding-top:10px}
.arquivos{list-style:none}
.arquivos li{padding:8px 0;flex-wrap:nowrap}
.arquivos span{flex:1;min-width:0;overflow-wrap:anywhere;color:inherit}
.arquivos button{font-size:14px;padding:6px 14px}
h2.secao{margin-top:30px}
h3{font-size:18px;margin-top:14px}
</style>`;

module.exports = ({ pagina, esc, emCasa }) => {
  const botao = (acao, item, texto, a) => {
    const pergunta = acao === 'tirar' ? ` onsubmit="return confirm('Tirar do celular? Continua no Drive.')"` : '';
    const alvo = `i=${encodeURIComponent(item.chave)}${a ? `&a=${encodeURIComponent(a.id)}` : ''}`;
    return `<form method="post" action="/biblioteca/${acao}?${alvo}"${pergunta}><button class="${acao}">${texto}</button></form>`;
  };
  function cartao(item) {
    const t = TIPOS[item.tipo];
    const midias = item.arquivos.filter((a) => t.midia.test(a.rel)).sort((a, b) => a.rel.localeCompare(b.rel, 'pt-BR', { numeric: true }));
    const aqui = midias.filter((a) => existe(item.tipo, a.rel));
    const total = midias.reduce((s, a) => s + a.tam, 0);
    const n = midias.length;
    const meu = baixando?.split('|')[0] === item.chave;
    const naFila = fila.some((x) => x.split('|')[0] === item.chave);
    let onde = aqui.length === 0 ? 'Só no Drive' : aqui.length === n ? 'No celular' : `${aqui.length} no celular`;
    let botoes = (aqui.length < n ? botao('baixar', item, aqui.length ? 'Baixar o resto' : 'Baixar') : '') + (aqui.length ? botao('tirar', item, 'Tirar') : '');
    if (meu) onde = `Baixando, ${total ? Math.floor((aqui.reduce((s, a) => s + a.tam, 0) * 100) / total) : 0}% pronto`;
    else if (naFila) onde = 'Na fila';
    if (meu || naFila) botoes = '';
    const lista = midias.map((a) => `<li><span>${esc(a.rel.slice(item.pasta ? item.pasta.length + 1 : 0))}</span>${meu || naFila ? '' : existe(item.tipo, a.rel) ? botao('tirar', item, 'Tirar', a) : botao('baixar', item, 'Baixar', a)}</li>`).join('');
    const abrir = n > 1 ? `<details data-i="${esc(item.chave)}"><summary>Escolher arquivos</summary><ul class="arquivos">${lista}</ul></details>` : '';
    const mini = `<span class="mini${item.tipo === 'filme' ? ' alta' : ''}">${desenho(item.tipo)}<img src="/biblioteca/capa?i=${encodeURIComponent(item.chave)}" alt="" loading="lazy" onerror="this.remove()"></span>`;
    return { aqui: aqui.length > 0 || meu || naFila, html: `<li><div class="linha">${mini}<div class="texto"><b>${esc(item.nome)}</b><span>${n} ${n === 1 ? t.um : t.varios}, ${tamanho(total)}. ${onde}</span></div>${botoes}</div>${abrir}</li>` };
  }

  // folders that exist only on the phone (put there by cable)
  function soAqui(tipo, itens) {
    const conhecidas = new Set([...itens].map((i) => nomeLocal(i.pasta)));
    let pastas = [];
    try { pastas = fs.readdirSync(path.join(LOCAL, TIPOS[tipo].local), { withFileTypes: true }); } catch (e) { return ''; }
    return pastas.filter((p) => p.isDirectory() && !p.name.startsWith('.') && !conhecidas.has(p.name))
      .map((p) => `<li><div class="linha"><span class="mini">${desenho(tipo)}</span><div class="texto"><b>${esc(p.name)}</b><span>Só no celular. Envie ao Drive para guardar.</span></div></div></li>`).join('');
  }

  async function tela(aba) {
    let c;
    try { c = await catalogo(); } catch (erro) {
      return pagina(`<h1>Biblioteca</h1><p class="suave">Não consegui ler o Google Drive. Confira a internet e abra de novo.</p>`, true);
    }
    if (!ler()) await emOrdem(async () => { if (!ler()) gravar(adotar(c)); });
    const abas = Object.keys(TIPOS).map((t) => `<a href="/biblioteca?aba=${t}"${t === aba ? ' aria-current="page"' : ''}>${desenho(t)}${TIPOS[t].titulo}</a>`).join('');
    const secoes = [aba].map((tipo) => {
      const itens = [...c[tipo].values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
      const cartoes = itens.map(cartao);
      const celular = cartoes.filter((x) => x.aqui).map((x) => x.html).join('') + soAqui(tipo, itens);
      const drive = cartoes.filter((x) => !x.aqui).map((x) => x.html).join('');
      return `<h3>No celular</h3><ul class="itens">${celular || '<li>Nada ainda</li>'}</ul>
<h3>Para baixar</h3><ul class="itens">${drive || '<li>Tudo o que está no Drive já está no celular</li>'}</ul>`;
    }).join('');
    // keep the open lists open while the page refreshes during a download
    const lembrar = `<script>for (const d of document.querySelectorAll('details[data-i]')) { const k = 'aberto-' + d.dataset.i; d.open = sessionStorage.getItem(k) === '1'; d.addEventListener('toggle', () => sessionStorage.setItem(k, d.open ? '1' : '0')); }</script>`;
    return pagina(`${CSS}<h1>Biblioteca</h1><p class="suave">Tirar apaga só do celular: continua no Google Drive. ${tamanho(livre())} livres.</p>
<nav class="abas">${abas}</nav>
${aviso ? `<p class="estado alerta"><span class="ponto"></span>${esc(aviso)}</p>` : ''}${secoes}${lembrar}`, true, baixando ? 8 : 0);
  }

  // Films that are only in Drive, for the films screen. Empty without internet,
  // so that screen then shows only what is on the phone. Never keeps the page waiting long.
  const SONDA = process.env.NASPRO_SONDA || 'www.googleapis.com';
  const online = () => new Promise((ok) => {
    const s = require('net').connect({ host: SONDA, port: 443 });
    const fim = (r) => { s.destroy(); ok(r); };
    s.setTimeout(2500, () => fim(false));
    s.once('connect', () => fim(true));
    s.once('error', () => fim(false));
  });
  let lendo = null;
  async function filmesDoDrive() {
    if (!(await online())) return null;
    if (!guardado || Date.now() - quando >= 120000) lendo = lendo || catalogo(true).catch((e) => console.error('[biblioteca]', e.message)).finally(() => { lendo = null; });
    if (!guardado) await Promise.race([lendo, new Promise((ok) => setTimeout(ok, 8000))]);
    if (!guardado) return null;
    const cartoes = [];
    for (const item of guardado.filme.values()) {
      const videos = item.arquivos.filter((a) => TIPOS.filme.midia.test(a.rel));
      // loose files are one card each; a folder is one card
      for (const grupo of item.pasta ? [videos] : videos.map((v) => [v])) {
        if (!grupo.length || grupo.some((a) => existe('filme', a.rel))) continue;
        const nome = item.pasta || path.basename(grupo[0].rel, path.extname(grupo[0].rel));
        const id = item.pasta ? '' : grupo[0].id;
        const pedido = id ? `${item.chave}|${id}` : item.chave;
        const total = grupo.reduce((s, a) => s + a.tam, 0);
        cartoes.push({ chave: item.chave, id, nome: nomeLocal(nome), varios: grupo.length, tam: tamanho(total), baixando: baixando === pedido, naFila: fila.includes(pedido) });
      }
    }
    return cartoes.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  }

  // The Drive entry of a film that is on the phone, so its page can offer to remove it.
  function doFilme(arquivo) {
    if (!guardado) return null;
    const nome = path.basename(arquivo);
    for (const item of guardado.filme.values()) {
      const a = item.arquivos.find((x) => path.basename(nomeLocal(x.rel)) === nome && existe('filme', x.rel));
      if (a) return { chave: item.chave, id: a.id };
    }
    return null;
  }

  async function rota(req, res, url) {
    const abaDe = (u) => { try { const a = new URL(u, 'http://x').searchParams.get('aba'); return TIPOS[a] ? a : 'musica'; } catch (e) { return 'musica'; } };
    if (url === '/biblioteca/capa') {
      const arquivo = await miniatura(new URL(req.url, 'http://x').searchParams.get('i')).catch(() => null);
      if (!arquivo) { res.writeHead(404); res.end(); return true; }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' });
      res.end(fs.readFileSync(arquivo));
      return true;
    }
    if (url === '/biblioteca') {
      const html = await tela(abaDe(req.url));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return true;
    }
    const acao = url.match(/^\/biblioteca\/(baixar|tirar)$/);
    if (!acao || req.method !== 'POST') return false;
    // only from home or Tailscale, and only from a form of this same address
    let origem = '';
    try { origem = new URL(req.headers.origin || req.headers.referer).host; } catch (e) { /* no origin */ }
    const q = new URL(req.url, 'http://x').searchParams;
    const chave = q.get('i');
    const id = q.get('a');
    if (emCasa(req) && origem === req.headers.host && chave) {
      const pedido = id ? `${chave}|${id}` : chave;
      if (acao[1] === 'tirar') await tirar(chave, id).catch((erro) => { aviso = `Não consegui tirar: ${erro.message}`; });
      else if (pedido !== baixando && !fila.includes(pedido)) { fila.push(pedido); proximo(); }
    }
    // back to the screen the button was on
    const daBiblioteca = /\/biblioteca(\?|$)/.test(req.headers.referer || '');
    res.writeHead(303, { Location: daBiblioteca ? `/biblioteca?aba=${abaDe(req.headers.referer)}` : '/filmes' });
    res.end();
    return true;
  }

  const vigiar = () => { setTimeout(seguir, 20000); setInterval(seguir, 300000); };
  return { rota, vigiar, filmesDoDrive, doFilme };
};
module.exports.interno = { seguir, tirar, adotar, catalogo, ler, gravar, comListagem: (f) => { listar = f; quando = 0; guardado = null; }, aviso: () => aviso };
