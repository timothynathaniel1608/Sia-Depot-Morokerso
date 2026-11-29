// Tes view laporan: /api/laporan
const db = require('../lib/db');

module.exports = async (req, res) => {
  try {
    const [neracaSaldo, labaRugi, modal, piutang] = await Promise.all([
      db.query('SELECT * FROM v_trial_balance ORDER BY code'),
      db.query('SELECT * FROM v_income_statement'),
      db.query('SELECT * FROM v_equity_changes'),
      db.query('SELECT * FROM v_customer_credit_status ORDER BY name'),
    ]);
    res.status(200).json({
      ok: true,
      neraca_saldo: neracaSaldo.rows,
      laba_rugi: labaRugi.rows[0],
      perubahan_modal: modal.rows[0],
      piutang: piutang.rows,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
