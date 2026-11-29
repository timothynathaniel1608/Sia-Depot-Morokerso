// Tes koneksi: buka https://DOMAIN-ANDA.vercel.app/api/health
const db = require('../lib/db');

module.exports = async (req, res) => {
  try {
    const a = await db.query('SELECT NOW() AS waktu_server, current_database() AS database');
    const b = await db.query(`
      SELECT (SELECT COUNT(*) FROM accounts)        AS jumlah_akun,
             (SELECT COUNT(*) FROM menu_items)      AS jumlah_menu,
             (SELECT COUNT(*) FROM journal_entries) AS jumlah_jurnal,
             (SELECT COUNT(*) FROM v_unbalanced_journals) AS jurnal_tidak_seimbang`);
    res.status(200).json({ ok: true, ...a.rows[0], ...b.rows[0] });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
