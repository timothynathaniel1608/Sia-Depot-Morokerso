import { neon } from '@neondatabase/serverless';

export default async function handler(req, res) {
  if (!process.env.DATABASE_URL) {
    return res.status(500).json({ ok: false, error: 'DATABASE_URL belum diisi.' });
  }

  const sql = neon(process.env.DATABASE_URL);

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS sia_app_state (
        id TEXT PRIMARY KEY,
        payload JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;

    const colsRes = await sql`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'menu_items'
    `;
    const cols = new Set(colsRes.map(r => r.column_name));

    if (req.method === 'GET') {
      const rows = await sql`SELECT payload FROM sia_app_state WHERE id = 'main' LIMIT 1`;
      const menuRows = await sql`SELECT * FROM menu_items ORDER BY menu_id ASC`;
      return res.status(200).json({
        ok: true,
        state: rows[0]?.payload || null,
        menuItems: menuRows.map(m => ({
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
      const { menuItems = [], state } = req.body || {};
      const activeIds = [];

      for (const item of menuItems) {
        activeIds.push(item.id);
        await sql`
          INSERT INTO menu_items (menu_id, name, category, emoji, price, hpp)
          VALUES (${item.id}, ${item.name}, ${item.category}, ${item.emoji}, ${item.price}, ${item.hpp})
          ON CONFLICT (menu_id) DO UPDATE SET
            name = EXCLUDED.name,
            category = EXCLUDED.category,
            emoji = EXCLUDED.emoji,
            price = EXCLUDED.price,
            hpp = EXCLUDED.hpp
        `;
        if (cols.has('stock')) {
          await sql`UPDATE menu_items SET stock = ${item.stock} WHERE menu_id = ${item.id}`;
        }
        if (cols.has('status')) {
          await sql`UPDATE menu_items SET status = ${item.status} WHERE menu_id = ${item.id}`;
        }
        if (cols.has('description')) {
          await sql`UPDATE menu_items SET description = ${item.desc || ''} WHERE menu_id = ${item.id}`;
        }
      }

      if (activeIds.length > 0) {
        await sql`DELETE FROM menu_items WHERE NOT (menu_id = ANY(${activeIds}))`;
      }

      if (state) {
        await sql`
          INSERT INTO sia_app_state (id, payload, updated_at)
          VALUES ('main', ${JSON.stringify(state)}::jsonb, NOW())
          ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
        `;
      }

      return res.status(200).json({ ok: true, syncedMenus: activeIds.length });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}
