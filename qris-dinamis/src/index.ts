import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import crypto from 'crypto';
import QRCode from 'qrcode';
import { convertQRIS } from './core/converter.js'; // Ensure correct extension for TSX running
import { pool, initDatabase } from './db.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Initialize the database on startup
initDatabase();

// Middleware to check basic configuration
app.use((req, res, next) => {
  if (!process.env.SECRET_KEY || !process.env.STATIC_QRIS) {
    return res.status(500).json({ error: 'Server misconfiguration. Missing SECRET_KEY or STATIC_QRIS in .env' });
  }
  next();
});

// Top-up Endpoint
app.post('/api/topup', async (req, res) => {
  try {
    const { user_id, amount, signature } = req.body;

    // 1. Basic validation
    if (!user_id || !amount || !signature) {
      return res.status(400).json({ error: 'Missing required fields: user_id, amount, signature' });
    }

    const requestedAmount = Number(amount);
    if (isNaN(requestedAmount) || requestedAmount <= 0) {
      return res.status(400).json({ error: 'Invalid amount' });
    }

    // 2. Signature Validation
    // Signature pattern: sha256(user_id + amount + SECRET_KEY)
    const expectedSignature = crypto
      .createHash('sha256')
      .update(`${user_id}${amount}${process.env.SECRET_KEY}`)
      .digest('hex');

    if (signature !== expectedSignature) {
      return res.status(401).json({ error: 'Invalid signature' });
    }

    // 3. Generate Unique Code (e.g., 100 to 999)
    const unique_code = Math.floor(100 + Math.random() * 900);
    const total_amount = requestedAmount + unique_code;

    // 4. Convert Static QRIS to Dynamic QRIS
    const staticQRIS = process.env.STATIC_QRIS as string;
    const qris_payload = convertQRIS(staticQRIS, {
      amount: total_amount,
    });

    // 5. Generate External ID for tracking
    const external_id = `TRX-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

    // Date/Time calculation
    const now = new Date();
    const expiredAt = new Date(now.getTime() + 60 * 60 * 1000); // 1 hour expiration

    // 6. Save to Database
    const [result] = await pool.query(
      `INSERT INTO topup_transactions 
        (user_id, requested_amount, unique_code, total_amount, qris_payload, status, external_id, expired_at) 
       VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      [user_id, requestedAmount, unique_code, total_amount, qris_payload, external_id, expiredAt]
    );

    // Date formatting functions
    const formatDate = (date: Date) => {
      const pad = (n: number) => n.toString().padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    };

    const baseUrl = `${req.protocol}://${req.get('host')}`;

    // 7. Return Response
    return res.status(200).json({
      status: true,
      data: {
        id: external_id,
        reff_id: user_id, // Using user_id as reff_id, adjust if needed
        nominal: requestedAmount,
        tambahan: unique_code,
        fee: 0,
        get_balance: requestedAmount, // Assuming no fee deduction for balance
        qr_string: qris_payload,
        qr_image: `${baseUrl}/api/qr/${external_id}`,
        status: "pending",
        created_at: formatDate(now),
        expired_at: formatDate(expiredAt)
      },
      code: 200
    });

  } catch (error) {
    console.error('Error processing topup:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// QR Code Image Endpoint
app.get('/api/qr/:id', async (req, res) => {
  try {
    const { id } = req.params;
    
    // Fetch payload from database
    const [rows]: any = await pool.query('SELECT qris_payload FROM topup_transactions WHERE external_id = ?', [id]);
    
    if (rows.length === 0) {
      return res.status(404).send('QR Code not found');
    }

    const payload = rows[0].qris_payload;
    
    // Generate QR Code as data URL and strip the prefix to send as binary buffer
    const qrImage = await QRCode.toBuffer(payload, { width: 300, margin: 2 });
    
    res.setHeader('Content-Type', 'image/png');
    res.send(qrImage);
  } catch (error) {
    console.error('Error generating QR:', error);
    res.status(500).send('Internal server error');
  }
});

// Cancel Deposit Endpoint
app.post(['/api/deposit/cancel', '/deposit/cancel'], async (req, res) => {
  try {
    const { api_key, id } = req.body;

    // Validation
    if (!api_key || !id) {
      return res.status(400).json({ error: 'Missing required fields: api_key, id' });
    }

    if (api_key !== process.env.SECRET_KEY) {
      return res.status(401).json({ error: 'Invalid API Key' });
    }

    // Fetch transaction
    const [rows]: any = await pool.query('SELECT * FROM topup_transactions WHERE external_id = ?', [id]);
    
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Deposit not found' });
    }

    const transaction = rows[0];

    // Check status
    if (transaction.status !== 'PENDING') {
      return res.status(400).json({ error: `Cannot cancel deposit with status: ${transaction.status}` });
    }

    // Update status to CANCEL
    await pool.query("UPDATE topup_transactions SET status = 'CANCEL' WHERE external_id = ?", [id]);

    // Format date
    const formatDate = (date: Date) => {
      const pad = (n: number) => n.toString().padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    };

    return res.status(200).json({
      status: true,
      data: {
        id: transaction.external_id,
        status: "cancel",
        created_at: formatDate(transaction.created_at)
      },
      code: 200
    });

  } catch (error) {
    console.error('Error cancelling deposit:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Simple health check
app.get('/health', (req, res) => {
  res.json({ status: 'OK' });
});

// Auto-Expiry Task: Berjalan setiap 1 menit
setInterval(async () => {
  try {
    const [result]: any = await pool.query(
      "UPDATE topup_transactions SET status = 'EXPIRED' WHERE status = 'PENDING' AND expired_at < NOW()"
    );
    if (result.affectedRows > 0) {
      console.log(`[Auto-Expiry] ${result.affectedRows} transaksi telah kedaluwarsa.`);
    }
  } catch (error) {
    console.error('Error in Auto-Expiry task:', error);
  }
}, 60000); // 60000ms = 1 menit

app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});
