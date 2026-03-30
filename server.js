require('dotenv').config();
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcrypt');
const path = require('path');
const pool = require('./database');

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: 'board-secret-key-2024',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 24 }
}));

// ── 인증 미들웨어 ─────────────────────────────
function requireLogin(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ message: '로그인이 필요합니다.' });
  }
  next();
}

// ── 회원가입 ──────────────────────────────────
app.post('/api/register', async (req, res) => {
  const { username, email, password } = req.body;
  if (!username || !email || !password) {
    return res.status(400).json({ message: '모든 필드를 입력해주세요.' });
  }
  try {
    const hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      'INSERT INTO users (username, email, password) VALUES ($1, $2, $3) RETURNING id',
      [username, email, hash]
    );
    res.json({ message: '회원가입 성공', userId: result.rows[0].id });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ message: '이미 사용 중인 아이디 또는 이메일입니다.' });
    }
    res.status(500).json({ message: '서버 오류' });
  }
});

// ── 로그인 ────────────────────────────────────
app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ message: '아이디와 비밀번호를 입력해주세요.' });
  }
  const result = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
  const user = result.rows[0];
  if (!user) {
    return res.status(401).json({ message: '아이디 또는 비밀번호가 틀렸습니다.' });
  }
  const match = await bcrypt.compare(password, user.password);
  if (!match) {
    return res.status(401).json({ message: '아이디 또는 비밀번호가 틀렸습니다.' });
  }
  req.session.userId = user.id;
  req.session.username = user.username;
  res.json({ message: '로그인 성공', username: user.username });
});

// ── 로그아웃 ──────────────────────────────────
app.post('/api/logout', (req, res) => {
  req.session.destroy();
  res.json({ message: '로그아웃 되었습니다.' });
});

// ── 현재 로그인 사용자 ─────────────────────────
app.get('/api/me', (req, res) => {
  if (!req.session.userId) return res.json({ loggedIn: false });
  res.json({ loggedIn: true, userId: req.session.userId, username: req.session.username });
});

// ── 게시글 목록 ───────────────────────────────
app.get('/api/posts', async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = 10;
  const offset = (page - 1) * limit;
  const posts = await pool.query(`
    SELECT p.id, p.title, p.created_at, u.username,
           (SELECT COUNT(*) FROM comments WHERE post_id = p.id)::int AS comment_count
    FROM posts p JOIN users u ON p.user_id = u.id
    ORDER BY p.id DESC
    LIMIT $1 OFFSET $2
  `, [limit, offset]);
  const total = (await pool.query('SELECT COUNT(*)::int AS cnt FROM posts')).rows[0].cnt;
  res.json({ posts: posts.rows, total, page, totalPages: Math.ceil(total / limit) });
});

// ── 게시글 상세 ───────────────────────────────
app.get('/api/posts/:id', async (req, res) => {
  const result = await pool.query(`
    SELECT p.*, u.username
    FROM posts p JOIN users u ON p.user_id = u.id
    WHERE p.id = $1
  `, [req.params.id]);
  if (!result.rows[0]) return res.status(404).json({ message: '게시글을 찾을 수 없습니다.' });
  res.json(result.rows[0]);
});

// ── 게시글 작성 ───────────────────────────────
app.post('/api/posts', requireLogin, async (req, res) => {
  const { title, content } = req.body;
  if (!title || !content) {
    return res.status(400).json({ message: '제목과 내용을 입력해주세요.' });
  }
  const result = await pool.query(
    'INSERT INTO posts (user_id, title, content) VALUES ($1, $2, $3) RETURNING id',
    [req.session.userId, title, content]
  );
  res.json({ message: '게시글 작성 완료', postId: result.rows[0].id });
});

// ── 게시글 수정 ───────────────────────────────
app.put('/api/posts/:id', requireLogin, async (req, res) => {
  const post = (await pool.query('SELECT * FROM posts WHERE id = $1', [req.params.id])).rows[0];
  if (!post) return res.status(404).json({ message: '게시글을 찾을 수 없습니다.' });
  if (post.user_id !== req.session.userId) {
    return res.status(403).json({ message: '수정 권한이 없습니다.' });
  }
  const { title, content } = req.body;
  await pool.query(
    'UPDATE posts SET title = $1, content = $2, updated_at = NOW() WHERE id = $3',
    [title, content, req.params.id]
  );
  res.json({ message: '수정 완료' });
});

// ── 게시글 삭제 ───────────────────────────────
app.delete('/api/posts/:id', requireLogin, async (req, res) => {
  const post = (await pool.query('SELECT * FROM posts WHERE id = $1', [req.params.id])).rows[0];
  if (!post) return res.status(404).json({ message: '게시글을 찾을 수 없습니다.' });
  if (post.user_id !== req.session.userId) {
    return res.status(403).json({ message: '삭제 권한이 없습니다.' });
  }
  await pool.query('DELETE FROM posts WHERE id = $1', [req.params.id]);
  res.json({ message: '삭제 완료' });
});

// ── 댓글 목록 ─────────────────────────────────
app.get('/api/posts/:id/comments', async (req, res) => {
  const result = await pool.query(`
    SELECT c.id, c.content, c.created_at, c.user_id, u.username
    FROM comments c JOIN users u ON c.user_id = u.id
    WHERE c.post_id = $1
    ORDER BY c.id ASC
  `, [req.params.id]);
  res.json(result.rows);
});

// ── 댓글 작성 ─────────────────────────────────
app.post('/api/posts/:id/comments', requireLogin, async (req, res) => {
  const { content } = req.body;
  if (!content) return res.status(400).json({ message: '내용을 입력해주세요.' });
  const post = (await pool.query('SELECT id FROM posts WHERE id = $1', [req.params.id])).rows[0];
  if (!post) return res.status(404).json({ message: '게시글을 찾을 수 없습니다.' });
  const result = await pool.query(
    'INSERT INTO comments (post_id, user_id, content) VALUES ($1, $2, $3) RETURNING id',
    [req.params.id, req.session.userId, content]
  );
  res.json({ message: '댓글 작성 완료', commentId: result.rows[0].id });
});

// ── 댓글 삭제 ─────────────────────────────────
app.delete('/api/comments/:id', requireLogin, async (req, res) => {
  const comment = (await pool.query('SELECT * FROM comments WHERE id = $1', [req.params.id])).rows[0];
  if (!comment) return res.status(404).json({ message: '댓글을 찾을 수 없습니다.' });
  if (comment.user_id !== req.session.userId) {
    return res.status(403).json({ message: '삭제 권한이 없습니다.' });
  }
  await pool.query('DELETE FROM comments WHERE id = $1', [req.params.id]);
  res.json({ message: '댓글 삭제 완료' });
});

app.listen(PORT, () => {
  console.log(`서버 실행 중: http://localhost:${PORT}`);
});
