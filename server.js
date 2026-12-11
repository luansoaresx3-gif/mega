const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8080;
const TOKEN = process.env.BLACKFLOW_TOKEN || '297e3539cd023bbcfcef88f9681da6ba02d766dc954ba3295f4fe5d361111706';
const ROOT = path.resolve(__dirname);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
};

function httpsGetJson(targetUrl, redirects = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(targetUrl, {
      headers: { 'Accept': 'application/json', 'User-Agent': 'NodeBackend/1.0' },
      timeout: 15000
    }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        const nextUrl = new URL(res.headers.location, targetUrl).toString();
        res.resume();
        return resolve(httpsGetJson(nextUrl, redirects - 1));
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode || 200, body: JSON.parse(raw) });
        } catch (e) {
          resolve({ statusCode: res.statusCode || 502, body: { error: 'Resposta invalida da API', raw } });
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
  });
}

function unwrap(val) {
  if (Array.isArray(val)) return val[0] && typeof val[0] === 'object' ? val[0] : null;
  return val && typeof val === 'object' ? val : null;
}

function pick(objs, keys) {
  for (const obj of objs) {
    if (!obj || typeof obj !== 'object') continue;
    for (const k of keys) {
      if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '') {
        return obj[k];
      }
    }
  }
  return '';
}

function normalizeCpfPayload(raw, cleanCPF) {
  if (!raw || typeof raw !== 'object') return raw;
  const sources = [
    unwrap(raw.dados), unwrap(raw.data), unwrap(raw.result),
    unwrap(raw.resultado), unwrap(raw.retorno), unwrap(raw.pessoa), unwrap(raw)
  ].filter(Boolean);

  const nome = pick(sources, ['nome', 'NOME', 'name', 'nome_completo', 'nomeCompleto', 'nome_da_pf', 'NOME_COMPLETO']);
  const nascimento = pick(sources, ['nascimento', 'NASCIMENTO', 'data_nascimento', 'DATA_NASCIMENTO', 'dataNascimento', 'nasc', 'NASC', 'dt_nascimento', 'DT_NASCIMENTO', 'birth_date']);
  const mae = pick(sources, ['mae', 'MAE', 'nome_mae', 'NOME_MAE', 'nomeMae', 'mae_nome', 'MAE_NOME']);
  const sexo = pick(sources, ['sexo', 'SEXO', 'genero', 'GENERO', 'gender']);
  const situacao = pick(sources, ['situacao', 'SITUACAO', 'situacao_cadastral', 'SITUACAO_CADASTRAL', 'status_cpf']) || 'REGULAR';
  const cpfVal = pick(sources, ['cpf', 'CPF']) || cleanCPF;

  if (!nome && (raw.error || raw.erro || raw.status === false || raw.success === false)) {
    return { isError: true, payload: raw };
  }

  const mapped = {
    cpf: cpfVal, CPF: cpfVal,
    nome, NOME: nome, name: nome, nome_completo: nome, nome_da_pf: nome,
    nascimento, NASCIMENTO: nascimento, nasc: nascimento, NASC: nascimento,
    data_nascimento: nascimento, dataNascimento: nascimento, dt_nascimento: nascimento,
    mae, MAE: mae, nome_mae: mae, NOME_MAE: mae, nomeMae: mae,
    sexo, SEXO: sexo, genero: sexo,
    situacao, situacao_cadastral: situacao
  };

  const out = Object.assign({ success: true, sucesso: true, status: 200 }, mapped, raw);
  for (const [k, v] of Object.entries(mapped)) {
    if (out[k] === undefined || out[k] === null || out[k] === '') out[k] = v;
  }
  out.dados = Array.isArray(raw.dados)
    ? raw.dados.map((it, i) => (i === 0 && it && typeof it === 'object' ? Object.assign({}, mapped, it) : it))
    : Object.assign({}, mapped, unwrap(raw.dados) || {});
  out.data = Array.isArray(raw.data)
    ? raw.data.map((it, i) => (i === 0 && it && typeof it === 'object' ? Object.assign({}, mapped, it) : it))
    : Object.assign({}, mapped, unwrap(raw.data) || {});
  out.result = Object.assign({}, mapped, unwrap(raw.result) || {});
  return { isError: false, payload: out };
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => resolve(b));
    req.on('error', () => resolve(''));
  });
}

// === FastSoft Gateway Integration ===
function loadFastsoftEnv() {
  try {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    const lines = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const i = t.indexOf('=');
      if (i === -1) continue;
      const k = t.slice(0, i).trim();
      let v = t.slice(i + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (k && !process.env[k]) process.env[k] = v;
    }
  } catch (e) {}
}
loadFastsoftEnv();

const FASTSOFT_FALLBACK_CPF = '52998224725';
const fastsoftTxStatus = new Map();

function fsIsValidCpf(cpf) {
  const c = String(cpf || '').replace(/\D/g, '');
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  for (let t = 9; t < 11; t++) {
    let sum = 0;
    for (let i = 0; i < t; i++) sum += Number(c[i]) * (t + 1 - i);
    let d = (sum * 10) % 11;
    if (d === 10) d = 0;
    if (d !== Number(c[t])) return false;
  }
  return true;
}

function fsSendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function fastsoftRequest(method, apiPath, payloadObj) {
  return new Promise((resolve, reject) => {
    const sk = process.env.FASTSOFT_SECRET_KEY || '';
    if (!sk) return resolve({ statusCode: 500, body: { error: 'FASTSOFT_SECRET_KEY nao configurada' } });
    const auth = Buffer.from(`x:${sk}`).toString('base64');
    const bodyStr = payloadObj ? JSON.stringify(payloadObj) : null;
    const headers = {
      'Authorization': `Basic ${auth}`,
      'Accept': 'application/json',
      'User-Agent': 'NodeBackend/1.0'
    };
    if (bodyStr) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);
    }
    const req = https.request({
      hostname: 'api.fastsoftbrasil.com',
      port: 443,
      path: apiPath,
      method,
      headers,
      timeout: 20000
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try { resolve({ statusCode: res.statusCode || 200, body: raw ? JSON.parse(raw) : {} }); }
        catch (e) { resolve({ statusCode: res.statusCode || 502, body: { error: 'Resposta invalida da FastSoft', raw } }); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timeout FastSoft')));
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function extractFastsoftPixCode(obj) {
  const root = (obj && obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) ? obj.data : obj;
  const pix = (root && root.pix) || (obj && obj.pix) || {};
  const candidates = [
    pix.payload, pix.pix_qrcode_text, pix.emv, pix.copyPaste, pix.copiaECola,
    pix.qrcodeText, pix.qrCodeText, pix.qrcode, pix.qrCode, pix.qr_code, pix.code,
    root && root.pix_code, root && root.qrcode, root && root.payload,
    obj && obj.pix_code, obj && obj.qrcode, obj && obj.payload
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().startsWith('000201')) return c.trim();
  }
  for (const c of candidates) {
    if (typeof c === 'string') {
      const s = c.trim();
      if (s && !s.startsWith('data:image') && !/^https?:\/\//i.test(s)) return s;
    }
  }
  return '';
}

function extractFastsoftTxId(obj) {
  const root = (obj && obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) ? obj.data : obj;
  const id = (root && (root.id ?? root.transactionId ?? root.transaction_id ?? root.payment_code))
    ?? (obj && (obj.id ?? obj.transactionId ?? obj.payment_code));
  return id !== undefined && id !== null ? String(id) : '';
}

function extractFastsoftStatus(obj) {
  const root = (obj && obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) ? obj.data : obj;
  const raw = String((root && (root.status || root.payment_status)) || (obj && (obj.status || obj.payment_status)) || 'PENDING').toLowerCase();
  if (['paid', 'approved', 'completed', 'concluida', 'confirmed'].includes(raw)) return 'paid';
  return raw;
}
// === Fim FastSoft Helpers ===

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const apiMatch = url.pathname.match(/\/api\/cpf(?:\.php)?(?:\/(\d+))?\/?$/i);

  if (apiMatch) {
    let rawCpf = url.searchParams.get('cpf') || apiMatch[1] || '';
    if (!rawCpf && req.method === 'POST') {
      const bodyStr = await readBody(req);
      try { rawCpf = JSON.parse(bodyStr).cpf || ''; } catch (e) {
        rawCpf = new URLSearchParams(bodyStr).get('cpf') || '';
      }
    }
    const cleanCPF = String(rawCpf).replace(/\D/g, '');
    if (cleanCPF.length !== 11) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ success: false, error: 'CPF invalido' }));
    }

    try {
      const apiUrl = `https://api.blackflow.online/consultar-filtrada/cpf?cpf=${cleanCPF}&token=${TOKEN}`;
      const { statusCode, body } = await httpsGetJson(apiUrl);
      const norm = normalizeCpfPayload(body, cleanCPF);
      const code = norm.isError ? (statusCode >= 400 ? statusCode : 404) : 200;
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(norm.payload));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ success: false, error: 'Erro ao consultar CPF', detail: err.message }));
    }
  }

  if (url.pathname === '/api/payment-router' && req.method === 'POST') {
    try {
      const bodyStr = await readBody(req);
      let inBody = {};
      try { inBody = JSON.parse(bodyStr || '{}'); } catch (e) {
        return fsSendJson(res, 400, { success: false, error: 'JSON invalido' });
      }
      const amount = Math.round(Number(inBody.payment_amount ?? inBody.amount ?? 0));
      if (!Number.isFinite(amount) || amount <= 0) {
        return fsSendJson(res, 400, { success: false, error: 'Valor invalido' });
      }
      const cust = (inBody.customer && typeof inBody.customer === 'object') ? inBody.customer : {};
      const rawDoc = typeof cust.document === 'object' && cust.document ? cust.document.number : cust.document;
      const cleanDoc = String(rawDoc || '').replace(/\D/g, '');
      const cpfFinal = fsIsValidCpf(cleanDoc) ? cleanDoc : FASTSOFT_FALLBACK_CPF;
      const cleanPhone = String(cust.phone || '').replace(/\D/g, '');
      const phoneFinal = (cleanPhone.length >= 10 && cleanPhone.length <= 11) ? cleanPhone : '11987654321';
      const emailRaw = String(cust.email || '').trim();
      const emailFinal = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : 'cliente@email.com';
      const nameFinal = String(cust.name || '').trim() || 'Cliente';
      const inItems = Array.isArray(inBody.items) && inBody.items.length
        ? inBody.items
        : [{ name: 'Bolao Ebook', price: amount, quantity: 1 }];
      const items = inItems.map((it) => {
        const qty = Math.max(1, parseInt(it.quantity || 1, 10) || 1);
        const unitPrice = Math.round(Number(it.unitPrice ?? it.price ?? amount));
        return {
          title: 'EBOOK',
          unitPrice: unitPrice > 0 ? unitPrice : amount,
          quantity: qty,
          tangible: Boolean(it.tangible)
        };
      });
      const fsPayload = {
        amount,
        currency: 'BRL',
        paymentMethod: 'PIX',
        customer: {
          name: nameFinal,
          email: emailFinal,
          phone: phoneFinal,
          document: { number: cpfFinal, type: 'CPF' }
        },
        items,
        pix: { expiresInDays: 1 }
      };
      const reqHost = String(req.headers.host || '');
      const autoPostback = (reqHost && !/localhost|127\.0\.0\.1/i.test(reqHost)) ? ('https://' + reqHost + '/webhook/fastsoft') : '';
      if (process.env.FASTSOFT_POSTBACK_URL || autoPostback) fsPayload.postbackUrl = process.env.FASTSOFT_POSTBACK_URL || autoPostback;
      const { statusCode, body } = await fastsoftRequest('POST', '/api/user/transactions', fsPayload);
      const pixCode = extractFastsoftPixCode(body);
      const txId = extractFastsoftTxId(body);
      const status = extractFastsoftStatus(body);
      if (statusCode >= 400 || !pixCode) {
        console.error('[FastSoft POST Erro]', statusCode, JSON.stringify(body));
        return fsSendJson(res, statusCode >= 400 ? statusCode : 502, {
          success: false,
          error: (body && (body.message || body.error)) || 'Erro ao gerar PIX',
          detail: body
        });
      }
      if (txId) fastsoftTxStatus.set(txId, status);
      return fsSendJson(res, 200, {
        success: true,
        payment_code: txId,
        payment_status: status,
        pix_code: pixCode,
        pix: { pix_qrcode_text: pixCode },
        data: { payment_status: status }
      });
    } catch (err) {
      console.error('[FastSoft POST Exception]', err);
      return fsSendJson(res, 502, { success: false, error: 'Erro de comunicacao com FastSoft', detail: err.message });
    }
  }

  if (url.pathname === '/api/payment-router' && req.method === 'GET') {
    const txId = String(url.searchParams.get('tx') || '').trim();
    if (!txId) return fsSendJson(res, 400, { success: false, error: 'Parametro tx obrigatorio' });
    if (fastsoftTxStatus.get(txId) === 'paid') {
      return fsSendJson(res, 200, { payment_status: 'paid', data: { payment_status: 'paid' } });
    }
    try {
      const { statusCode, body } = await fastsoftRequest('GET', `/api/user/transactions/${encodeURIComponent(txId)}`);
      const status = extractFastsoftStatus(body);
      if (status === 'paid') fastsoftTxStatus.set(txId, 'paid');
      return fsSendJson(res, statusCode >= 400 ? statusCode : 200, {
        payment_status: status,
        data: { payment_status: status }
      });
    } catch (err) {
      return fsSendJson(res, 502, { payment_status: 'pending', error: err.message });
    }
  }

  if (url.pathname === '/webhook/fastsoft' && req.method === 'POST') {
    const bodyStr = await readBody(req);
    let hook = {};
    try { hook = JSON.parse(bodyStr || '{}'); } catch (e) {}
    const txId = extractFastsoftTxId(hook);
    const status = extractFastsoftStatus(hook);
    if (txId && status) fastsoftTxStatus.set(txId, status);
    return fsSendJson(res, 200, { received: true });
  }

  let relPath = '/';
  try { relPath = decodeURIComponent(url.pathname); } catch (e) {}
  let target = path.resolve(ROOT, '.' + relPath);
  if (!target.startsWith(ROOT)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  const relLow = relPath.toLowerCase();
  const baseLow = path.basename(target).toLowerCase();
  if (
    baseLow.startsWith('.env') ||
    baseLow.startsWith('server.js') ||
    baseLow === 'discloud.config' ||
    baseLow === 'package.json' ||
    baseLow === 'package-lock.json' ||
    baseLow.endsWith('.bak') ||
    baseLow.endsWith('.php') ||
    relLow.includes('/.git') ||
    relLow.includes('/node_modules')
  ) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }
  fs.readFile(target, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(content);
  });
}).listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor ativo em http://localhost:${PORT}`);
});