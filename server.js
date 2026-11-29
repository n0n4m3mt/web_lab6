require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const pgp = require('pg-promise')();
const swaggerUi = require('swagger-ui-express');
const YAML = require('yaml');

const app = express();
const PORT = process.env.PORT || 8080;

const db = pgp({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 5432,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
});

const openapiFile = fs.readFileSync(path.join(__dirname, 'openapi.yaml'), 'utf8');
const openapiDocument = YAML.parse(openapiFile);

app.use(express.json());

// Перехоплення невалідного JSON у тілі запиту
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  next(err);
});

// Інтерактивна документація Swagger UI
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiDocument));

// Допоміжні функції
const CODE_REGEX = /^[a-zA-Z0-9_-]{3,32}$/;
const RESERVED_CODES = new Set(['docs', 'health', 'api']);
const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function isValidHttpUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function generateCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let result = '';
  for (let i = 0; i < length; i++) {
    result += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return result;
}

function formatLink(row, req) {
  const baseUrl = `${req.protocol}://${req.get('host')}`;
  return {
    short_code: row.short_code,
    short_url: `${baseUrl}/${row.short_code}`,
    original_url: row.original_url,
    clicks: row.clicks,
    created_at: row.created_at,
  };
}

// 1. Перевірка стану сервера та БД
app.get('/health', async (req, res) => {
  try {
    await db.one('SELECT 1 AS ok');
    res.status(200).json({ status: 'ok', database: 'connected' });
  } catch (err) {
    res.status(503).json({ status: 'error', database: 'disconnected' });
  }
});

// 2. Отримання переліку всіх посилань
app.get('/api/links', async (req, res, next) => {
  try {
    const rows = await db.any(
      'SELECT short_code, original_url, clicks, created_at FROM links ORDER BY created_at DESC'
    );
    res.status(200).json(rows.map((row) => formatLink(row, req)));
  } catch (err) {
    next(err);
  }
});

// 3. Створення короткого посилання
app.post('/api/links', async (req, res, next) => {
  try {
    const { original_url, alias } = req.body || {};

    if (!original_url || !isValidHttpUrl(original_url)) {
      return res.status(400).json({ error: 'Invalid or missing original_url (must start with http:// or https://)' });
    }

    let shortCode;

    if (alias !== undefined && alias !== null && alias !== '') {
      if (typeof alias !== 'string' || !CODE_REGEX.test(alias)) {
        return res.status(400).json({ error: 'Alias must be 3-32 characters (letters, digits, _, -)' });
      }
      if (RESERVED_CODES.has(alias.toLowerCase())) {
        return res.status(409).json({ error: 'This alias is reserved' });
      }
      shortCode = alias;
    } else {
      // Генерація унікального коду із захистом від колізій
      for (let attempt = 0; attempt < 10; attempt++) {
        const candidate = generateCode(6);
        if (RESERVED_CODES.has(candidate.toLowerCase())) continue;
        const exists = await db.oneOrNone('SELECT 1 FROM links WHERE short_code = $1', [candidate]);
        if (!exists) {
          shortCode = candidate;
          break;
        }
      }
      if (!shortCode) {
        return res.status(500).json({ error: 'Failed to generate unique short code' });
      }
    }

    const created = await db.one(
      `INSERT INTO links (short_code, original_url)
       VALUES ($1, $2)
       RETURNING short_code, original_url, clicks, created_at`,
      [shortCode, original_url]
    );

    res
      .status(201)
      .location(`/api/links/${created.short_code}`)
      .json(formatLink(created, req));
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Short code or alias already exists' });
    }
    next(err);
  }
});

// 4. Отримання інформації про одне посилання
app.get('/api/links/:code', async (req, res, next) => {
  try {
    const { code } = req.params;
    if (!CODE_REGEX.test(code)) {
      return res.status(400).json({ error: 'Invalid short code format' });
    }

    const link = await db.oneOrNone(
      'SELECT short_code, original_url, clicks, created_at FROM links WHERE short_code = $1',
      [code]
    );

    if (!link) {
      return res.status(404).json({ error: 'Short link not found' });
    }

    res.status(200).json(formatLink(link, req));
  } catch (err) {
    next(err);
  }
});

// 5. Оновлення оригінальної адреси існуючого посилання
app.patch('/api/links/:code', async (req, res, next) => {
  try {
    const { code } = req.params;
    const { original_url } = req.body || {};

    if (!CODE_REGEX.test(code)) {
      return res.status(400).json({ error: 'Invalid short code format' });
    }

    if (!original_url || !isValidHttpUrl(original_url)) {
      return res.status(400).json({ error: 'Invalid or missing original_url (must start with http:// or https://)' });
    }

    const updated = await db.oneOrNone(
      `UPDATE links
       SET original_url = $1
       WHERE short_code = $2
       RETURNING short_code, original_url, clicks, created_at`,
      [original_url, code]
    );

    if (!updated) {
      return res.status(404).json({ error: 'Short link not found' });
    }

    res.status(200).json(formatLink(updated, req));
  } catch (err) {
    next(err);
  }
});

// 6. Видалення короткого посилання
app.delete('/api/links/:code', async (req, res, next) => {
  try {
    const { code } = req.params;
    if (!CODE_REGEX.test(code)) {
      return res.status(400).json({ error: 'Invalid short code format' });
    }

    const result = await db.result('DELETE FROM links WHERE short_code = $1', [code]);
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Short link not found' });
    }

    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// 7. Перехід за коротким посиланням (редирект + лічильник)
app.get('/:code', async (req, res, next) => {
  try {
    const { code } = req.params;
    if (!CODE_REGEX.test(code)) {
      return res.status(400).json({ error: 'Invalid short code format' });
    }

    const link = await db.oneOrNone(
      `UPDATE links
       SET clicks = clicks + 1
       WHERE short_code = $1
       RETURNING original_url`,
      [code]
    );

    if (!link) {
      return res.status(404).json({ error: 'Short link not found' });
    }

    res.redirect(302, link.original_url);
  } catch (err) {
    next(err);
  }
});

// Обробник неіснуючих маршрутів (404)
app.use((req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Централізований обробник помилок сервера (500)
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
  console.log(`Swagger UI available at http://localhost:${PORT}/docs`);
});
