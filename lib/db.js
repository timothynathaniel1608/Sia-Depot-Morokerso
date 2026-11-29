const { Pool, types } = require('pg');

// Agar angka & tanggal dikembalikan sebagai tipe yang benar (bukan string):
types.setTypeParser(1700, (v) => parseFloat(v)); // NUMERIC -> number
types.setTypeParser(20, (v) => parseInt(v, 10)); // BIGINT (COUNT) -> number
types.setTypeParser(1082, (v) => v);             // DATE -> 'YYYY-MM-DD' (tanpa geser zona waktu)

let pool;
function getPool() {
  if (!pool) {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL belum diisi di Environment Variables.');
    }
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.PGSSL_DISABLE ? false : { rejectUnauthorized: false },
      max: 1, // serverless: 1 koneksi per instance sudah cukup
    });
  }
  return pool;
}

module.exports = { query: (text, params) => getPool().query(text, params) };
