// New film in Drive: rename folder, video, subtitle and cover to "Title (Year)" and add a cover.
// The only part of the NASPro that changes Drive, and it only renames and adds, never deletes.
// Title in Portuguese and cover from TMDB; IMDb code from TMDB, year from the official IMDb file.
// This product uses the TMDB API but is not endorsed or certified by TMDB.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const { Readable } = require('stream');
const { execFile } = require('child_process');

const REMOTO = process.env.NASPRO_FILMES || 'celular:SERVIDOR/FIILMES';
const ESTADO = process.env.NASPRO_NOMES || path.join(__dirname, 'nomes.json');
const LIGADO = path.join(__dirname, 'nomes.ligado');
const VIDEO = /\.(mp4|mkv|webm|avi|mov|m4v)$/i;
const IMAGEM = /\.(jpe?g|png|webp)$/i;
const RUIDO = /\b(2160p|1080p|720p|480p|4k|bluray|brrip|web-?dl|webrip|hdtv|x26[45]|h26[45]|hevc|dublado|dual|legendado|5\.1)\b/i;

const rclone = (args) => new Promise((ok, falha) => {
  execFile('rclone', args, { maxBuffer: 32 * 1024 * 1024, timeout: 600000 }, (erro, saida, err) => (erro ? falha(new Error(String(err || erro).trim().split('\n').pop())) : ok(saida)));
});
const config = (nome) => {
  try { return fs.readFileSync(path.join(os.homedir(), 'config.env'), 'utf8').match(new RegExp(`^\\s*(?:export\\s+)?${nome}\\s*=\\s*["']?([^"'\\s]+)`, 'm'))?.[1]; } catch (e) { return undefined; }
};

async function tmdb(rota, parametros) {
  const k = config('TMDB_KEY') || '';
  const url = new URL(`https://api.themoviedb.org/3/${rota}`);
  for (const [n, v] of Object.entries({ language: 'pt-BR', ...parametros })) if (v) url.searchParams.set(n, v);
  if (k.length <= 40) url.searchParams.set('api_key', k);
  const r = await fetch(url, { headers: k.length > 40 ? { Authorization: `Bearer ${k}` } : {}, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`TMDB ${r.status}`);
  return r.json();
}

// Year as IMDb has it: stream the official file and stop at the line of this title.
let anoImdb = async (id) => {
  const r = await fetch('https://datasets.imdbws.com/title.basics.tsv.gz', { signal: AbortSignal.timeout(900000) });
  if (!r.ok) throw new Error(`IMDb ${r.status}`);
  const fonte = Readable.fromWeb(r.body);
  const linhas = readline.createInterface({ input: fonte.pipe(zlib.createGunzip()), crlfDelay: Infinity });
  for await (const l of linhas) {
    if (l.startsWith(`${id}\t`)) { fonte.destroy(); return l.split('\t')[5].replace('\\N', ''); }
  }
  return '';
};

const simples = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/ 1$/, '');
const semProibidos = (s) => s.replace(/[:/\\?*"<>|]/g, '').replace(/\s+/g, ' ').trim();

function pista(nome) {
  const limpo = nome.replace(/[._]+/g, ' ');
  const anos = [...limpo.matchAll(/(?<=[\s([])((?:19|20)\d\d)(?=$|[\s)\]])/g)];
  const ano = anos.at(-1);
  const corte = Math.min(...[ano?.index, limpo.match(RUIDO)?.index].filter((x) => x > 0), limpo.length);
  return { titulo: limpo.slice(0, corte).replace(/[\s([-]+$/, ''), ano: ano?.[1] };
}

// Returns the film only when there is no doubt about which one it is.
async function identificar(nomes, serie) {
  const tipo = serie ? 'tv' : 'movie';
  for (const nome of nomes) {
    const { titulo, ano } = pista(nome);
    if (!titulo) continue;
    const { results } = await tmdb(`search/${tipo}`, { query: titulo });
    const anoDe = (x) => Number((x.release_date || x.first_air_date || '').slice(0, 4));
    let bons = results.filter((x) => [x.title, x.original_title, x.name, x.original_name].some((t) => t && simples(t) === simples(titulo)));
    if (ano) bons = bons.filter((x) => Math.abs(anoDe(x) - ano) <= 1);
    if (bons.length === 1) {
      const d = await tmdb(`${tipo}/${bons[0].id}`, { append_to_response: 'external_ids' });
      return { titulo: d.title || d.name, imdb: d.external_ids?.imdb_id, poster: d.poster_path, anoTmdb: String(anoDe(bons[0])) };
    }
  }
  return null;
}

const ler = () => { try { return JSON.parse(fs.readFileSync(ESTADO, 'utf8')); } catch (e) { return null; } };
const gravar = (e) => fs.writeFileSync(ESTADO, JSON.stringify(e));
let avisar = async (texto) => {
  const k = config('BOT_TOKEN');
  const chat = config('CHAT_ID');
  if (k && chat) await fetch(`https://api.telegram.org/bot${k}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: texto }), signal: AbortSignal.timeout(20000) }).catch(() => {});
};

async function listar() {
  const [p, a] = await Promise.all([rclone(['lsjson', '--dirs-only', REMOTO]), rclone(['lsjson', '-R', '--files-only', REMOTO])]);
  const arquivos = JSON.parse(a);
  return JSON.parse(p).map((d) => ({
    id: d.ID || d.Path,
    nome: d.Path,
    arquivos: arquivos.filter((x) => x.Path.startsWith(`${d.Path}/`)).map((x) => ({ rel: x.Path.slice(d.Path.length + 1), tam: x.Size })),
  }));
}

async function tratar(pasta, todas) {
  const videos = pasta.arquivos.filter((a) => VIDEO.test(a.rel));
  const serie = videos.some((a) => /s\d{1,2}\s?e\d{1,3}/i.test(a.rel));
  if (!videos.length) return false;
  const duvida = async (porque) => { await avisar(`NASPro: não mexi em "${pasta.nome}". ${porque} Deixe o nome da pasta como "Título (Ano)" no Drive.`); return true; };
  if (!serie && videos.length > 1) return duvida('Há mais de um vídeo na pasta.');
  const baseVideo = serie ? null : path.posix.basename(videos[0].rel, path.extname(videos[0].rel));
  const achado = await identificar([pasta.nome, baseVideo].filter(Boolean), serie);
  if (!achado?.imdb) return duvida('Não tenho certeza de qual filme é.');
  const ano = serie ? '' : await anoImdb(achado.imdb);
  if (!serie && !ano) return duvida('Não achei o ano no IMDb.');
  // series keep the folder name without year
  const novo = semProibidos(serie ? achado.titulo : `${achado.titulo} (${ano})`);
  let raiz = `${REMOTO}/${pasta.nome}`;
  if (novo !== pasta.nome) {
    if (todas.some((o) => o.id !== pasta.id && simples(o.nome) === simples(novo))) return duvida(`Já existe "${novo}".`);
    await rclone(['moveto', raiz, `${REMOTO}/${novo}`]);
    raiz = `${REMOTO}/${novo}`;
  }
  // video, subtitle, cover and notes keep what comes after the old name (".pt-BR.srt")
  for (const a of pasta.arquivos) {
    if (a.rel.includes('/')) continue;
    const velho = [baseVideo, pasta.nome].filter(Boolean).find((v) => a.rel.startsWith(`${v}.`));
    let para = velho ? novo + a.rel.slice(velho.length) : null;
    if (!para && !serie && /\.(srt|ass|vtt|sub)$/i.test(a.rel) && pasta.arquivos.filter((x) => /\.(srt|ass|vtt|sub)$/i.test(x.rel)).length === 1) para = novo + path.extname(a.rel);
    if (para && para !== a.rel && !pasta.arquivos.some((x) => x.rel === para)) await rclone(['moveto', `${raiz}/${a.rel}`, `${raiz}/${para}`]);
  }
  // a cover the owner put there is kept
  if (achado.poster && !pasta.arquivos.some((a) => !a.rel.includes('/') && IMAGEM.test(a.rel))) {
    const r = await fetch(`https://image.tmdb.org/t/p/w500${achado.poster}`, { signal: AbortSignal.timeout(30000) });
    if (r.ok) {
      const tmp = path.join(os.tmpdir(), 'naspro-capa.jpg');
      fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
      await rclone(['copyto', tmp, `${raiz}/${novo}.jpg`]);
      fs.rmSync(tmp, { force: true });
    }
  }
  if (novo !== pasta.nome) await avisar(`NASPro: "${pasta.nome}" agora é "${novo}".`);
  return true;
}

let rodando = false;
async function passada() {
  if (rodando) return;
  rodando = true;
  try {
    const pastas = await listar();
    let e = ler();
    // what is already in Drive when it starts was checked by hand
    if (!e) { gravar({ feitos: Object.fromEntries(pastas.map((p) => [p.id, true])), vistos: {} }); return; }
    for (const p of pastas) {
      if (e.feitos[p.id]) continue;
      const assinatura = p.arquivos.map((a) => `${a.rel}:${a.tam}`).sort().join('|');
      // still uploading: wait until two looks in a row are equal
      if (e.vistos[p.id] !== assinatura) { e.vistos[p.id] = assinatura; gravar(e); continue; }
      try {
        if (await tratar(p, pastas)) { e.feitos[p.id] = true; delete e.vistos[p.id]; gravar(e); }
      } catch (erro) {
        console.error('[nomes]', p.nome, erro.message);
      }
    }
  } catch (erro) {
    console.error('[nomes]', erro.message);
  } finally {
    rodando = false;
  }
}

module.exports = {
  vigiar() {
    const olhar = () => { if (fs.existsSync(LIGADO)) passada(); };
    setTimeout(olhar, 40000);
    setInterval(olhar, 300000);
  },
  interno: { passada, identificar, pista, ler, semImdb: (f, a) => { anoImdb = f; avisar = a; } },
};
