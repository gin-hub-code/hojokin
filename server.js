// ============================================================
//  補助金ダッシュボード サーバー
//  GATUN株式会社 バックオフィス用
// ============================================================
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';
import nodemailer from 'nodemailer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// .env 読み込み（Render.com では環境変数で直接設定）
try {
  const env = readFileSync('.env', 'utf8');
  env.split('\n').forEach(line => {
    const [k, ...v] = line.split('=');
    if (k && !k.startsWith('#') && v.length) {
      process.env[k.trim()] = v.join('=').trim();
    }
  });
} catch {}

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const SEARCH_MODEL      = 'claude-sonnet-4-6';
const CLAUDE_MODEL      = 'claude-haiku-4-5-20251001';
const NOTIFY_EMAIL      = process.env.NOTIFY_EMAIL || 'ooki@gatun.co.jp';
const PORT              = process.env.PORT || 3000;

if (!ANTHROPIC_API_KEY) {
  console.error('❌ ANTHROPIC_API_KEY が設定されていません。.env ファイルを確認してください。');
  process.exit(1);
}

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================
//  ヘルパー: Anthropic API 呼び出し
// ============================================================
async function callAnthropic(body, extraHeaders = {}) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      ...extraHeaders
    },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Anthropic API Error ${res.status}`);
  return data;
}

// ============================================================
//  POST /api/search  — ウェブ検索（web_search tool使用）
// ============================================================
app.post('/api/search', async (req, res) => {
  const { query, allowed_domains } = req.body;
  if (!query) return res.status(400).json({ error: 'query が必要です', output: '' });

  const domainNote = allowed_domains?.length
    ? `\n優先参照サイト: ${allowed_domains.join(', ')}`
    : '';

  try {
    const data = await callAnthropic(
      {
        model: SEARCH_MODEL,
        max_tokens: 3000,
        tools: [{ type: 'web_search_20250305', name: 'web_search' }],
        messages: [{
          role: 'user',
          content: `以下のキーワードで日本の補助金・助成金情報をウェブ検索し、結果を詳しく日本語で報告してください。補助金名・申請期限・上限額・対象者・申請URL・概要を含めてください。${domainNote}\n\n検索クエリ: ${query}`
        }]
      },
      { 'anthropic-beta': 'web-search-2025-03-05' }
    );

    const output = data.content
      ?.filter(b => b.type === 'text')
      .map(b => b.text)
      .join('\n') || '';

    res.json({ output });
  } catch (err) {
    console.error('[search]', err.message);
    // web_search が使えない場合はknowledge-onlyで応答
    try {
      const fallback = await callAnthropic({
        model: CLAUDE_MODEL,
        max_tokens: 2000,
        messages: [{
          role: 'user',
          content: `日本の補助金・助成金について、学習データに基づいて以下のキーワードに関連する情報を報告してください。補助金名・申請期限・上限額・対象者・URLを含めてください。\n\nキーワード: ${query}`
        }]
      });
      const output = fallback.content?.[0]?.text || '';
      res.json({ output, fallback: true });
    } catch (e2) {
      res.status(500).json({ error: e2.message, output: '' });
    }
  }
});

// ============================================================
//  POST /api/claude  — テキスト分析・サマリー
// ============================================================
app.post('/api/claude', async (req, res) => {
  const { prompt } = req.body;
  if (!prompt) return res.status(400).json({ error: 'prompt が必要です', output: '' });

  try {
    const data = await callAnthropic({
      model: CLAUDE_MODEL,
      max_tokens: 4096,
      messages: [{ role: 'user', content: prompt }]
    });
    res.json({ output: data.content?.[0]?.text || '' });
  } catch (err) {
    console.error('[claude]', err.message);
    res.status(500).json({ error: err.message, output: '' });
  }
});

// ============================================================
//  POST /api/send-email  — メール送信（Nodemailer）
// ============================================================
app.post('/api/send-email', async (req, res) => {
  const { subject, body, to } = req.body;
  const recipient = to || NOTIFY_EMAIL;

  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) {
    // メール設定なし → 本文だけ返す（フロントでコピー用に表示）
    return res.json({ success: false, draft: body, message: 'メール設定未構成。本文をコピーしてください。' });
  }

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD
      }
    });
    await transporter.sendMail({
      from: process.env.GMAIL_USER,
      to: recipient,
      subject,
      text: body
    });
    res.json({ success: true, message: `${recipient} へ送信しました` });
  } catch (err) {
    console.error('[email]', err.message);
    res.status(500).json({ success: false, error: err.message, draft: body });
  }
});

// ============================================================
//  GET /  — ダッシュボード配信
// ============================================================
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ============================================================
//  起動
// ============================================================
app.listen(PORT, '0.0.0.0', () => {
  console.log(`
╔═══════════════════════════════════════════════╗
║  補助金ダッシュボード 起動完了                ║
║  URL: http://localhost:${PORT}                   ║
║  通知先: ${NOTIFY_EMAIL}               ║
╚═══════════════════════════════════════════════╝
  `);
});
