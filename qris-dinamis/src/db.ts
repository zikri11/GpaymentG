import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

// Create the connection pool. The pool-specific settings are the defaults
export const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'paymentgateway',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

// Function to initialize database table if it doesn't exist
export async function initDatabase() {
  try {
    const connection = await pool.getConnection();
    await connection.query(`
      CREATE TABLE IF NOT EXISTS topup_transactions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id VARCHAR(50) NOT NULL,
        requested_amount DECIMAL(10, 2) NOT NULL,
        unique_code INT NOT NULL,
        total_amount DECIMAL(10, 2) NOT NULL,
        qris_payload TEXT NOT NULL,
        status ENUM('PENDING', 'SUCCESS', 'EXPIRED', 'CANCEL') DEFAULT 'PENDING',
        external_id VARCHAR(100) UNIQUE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expired_at TIMESTAMP NOT NULL
      )
    `);
    console.log('Database initialized successfully.');
    connection.release();
  } catch (error) {
    console.error('Failed to initialize database:', error);
  }
}
