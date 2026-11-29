import pg from 'pg';

const { Pool } = pg;

let pool;
function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false }
    });
  }
  return pool;
}

export default async function handler(req, res) {
  if (!process.env.DATABASE_URL) {
    return res.status(500).json({ ok: false, error: 'DATABASE_URL belum diisi di Environment Variables.' });
  }

  try {
    const db = getPool();

    await db.query(`
      CREATE TABLE IF NOT EXISTS sia_app_state (
        id TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    const colsRes = await db.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'menu_items'
    `);
    const cols = new Set(colsRes.rows.map(r => r.column_name));

    if (req.method === 'GET') {
      const stateRes = await db.query(`SELECT payload FROM sia_app_state WHERE id = 'main' LIMIT 1`);
      const menuRes = await db.query(`SELECT * FROM menu_items ORDER BY menu_id ASC`);

      return res.status(200).json({
        ok: true,
        state: stateRes.rows[0]?.payload || null,
        menuItems: menuRes.rows.map(m => ({
          id: m.menu_id,
          name: m.name,
          category: m.category,
          emoji: m.emoji,
          price: Number(m.price),
          hpp: Number(m.hpp),
          stock: Number(m.stock ?? 30),
          status: m.status || 'Tersedia',
          desc: m.description || m.desc || ''
        }))
      });
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const { menuItems = [], state } = body;
      const activeIds = [];

      for (const item of menuItems) {
        activeIds.push(item.id);
        await db.query(
          `INSERT INTO menu_items (menu_id, name, category, emoji, price, hpp)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (menu_id) DO UPDATE SET
             name = EXCLUDED.name,
             category = EXCLUDED.category,
             emoji = EXCLUDED.emoji,
             price = EXCLUDED.price,
             hpp = EXCLUDED.hpp`,
          [item.id, item.name, item.category, item.emoji, item.price, item.hpp]
        );

        if (cols.has('stock')) {
          await db.query(`UPDATE menu_items SET stock = $1 WHERE menu_id = $2`, [item.stock, item.id]);
        }
        if (cols.has('status')) {
          await db.query(`UPDATE menu_items SET status = $1 WHERE menu_id = $2`, [item.status, item.id]);
        }
        if (cols.has('description')) {
          await db.query(`UPDATE menu_items SET description = $1 WHERE menu_id = $2`, [item.desc || '', item.id]);
        }
      }

      if (activeIds.length > 0) {
        await db.query(`DELETE FROM menu_items WHERE NOT (menu_id = ANY($1::text[]))`, [activeIds]);
      }

      if (state) {
        await db.query(
          `INSERT INTO sia_app_state (id, payload, updated_at)
           VALUES ('main', $1::jsonb, NOW())
           ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
          [JSON.stringify(state)]
        );
      }

      return res.status(200).json({ ok: true, syncedMenus: activeIds.length });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}
