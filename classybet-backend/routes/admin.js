const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { body, validationResult, query } = require('express-validator');

const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Bet = require('../models/Bet');
const Referral = require('../models/Referral');
const TopupTier = require('../models/TopupTier');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const { connectToMongoDB } = require('../utils/database');
const { sendTelegramNotification } = require('../utils/telegram');
const { sendSlackMessage } = require('../utils/slack');

const router = express.Router();

// Ensure database connection (important for serverless environments)
router.use(async (req, res, next) => {
  try {
    await connectToMongoDB();
    next();
  } catch (error) {
    console.error('Admin DB connection error:', error);
    res.status(500).json({ error: 'Database connection failed' });
  }
});

// Admin login
router.post(
  '/login',
  [
    body('email').isEmail().withMessage('Valid email is required'),
    body('password').notEmpty().withMessage('Password is required')
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: 'Validation failed', details: errors.array() });
      }

      const { email, password } = req.body;
      const admin = await User.findOne({ email, isAdmin: true });

      if (!admin) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      // Temporarily disable isActive check for admin login
      // if (!admin.isActive) {
      //   return res.status(403).json({ error: 'Account is suspended' });
      // }

      const passwordValid = await bcrypt.compare(password, admin.password);
      if (!passwordValid) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      const token = jwt.sign(
        {
          userId: admin._id,
          isAdmin: true,
          email: admin.email
        },
        process.env.JWT_SECRET,
        { expiresIn: '1d' }
      );

      await sendSlackMessage(
        process.env.SLACK_WEBHOOK_ADMIN_LOGIN,
        `:shield: *Admin Login*\nEmail: ${admin.email}\nTime: ${new Date().toLocaleString('en-KE', { timeZone: 'Africa/Nairobi' })}`
      );

      res.json({
        token,
        admin: {
          id: admin._id,
          email: admin.email,
          username: admin.username
        }
      });
    } catch (error) {
      console.error('Admin login error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// Verify admin token
router.get('/verify', authenticateToken, requireAdmin, (req, res) => {
  const adminId = req.user._id || req.user.id || req.userId;

  res.json({
    message: 'Token valid',
    admin: {
      id: adminId,
      email: req.user.email,
      username: req.user.username
    }
  });
});

// Dashboard statistics
router.get('/dashboard-stats', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const totalUsers = await User.countDocuments();
    const activeUsers = await User.countDocuments({ isActive: true });
    const totalBalanceAgg = await User.aggregate([
      { $group: { _id: null, total: { $sum: '$balance' } } }
    ]);
    const totalBalance = totalBalanceAgg[0]?.total || 0;

    const totalBets = await Bet.countDocuments();
    const totalTransactions = await Transaction.countDocuments();
    const pendingDeposits = await Transaction.countDocuments({ type: 'deposit', status: 'pending' });

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const todayRegistrations = await User.countDocuments({ createdAt: { $gte: todayStart } });
    const todayTransactionStats = await Transaction.aggregate([
      {
        $match: {
          createdAt: { $gte: todayStart },
          status: 'completed'
        }
      },
      {
        $group: {
          _id: '$type',
          count: { $sum: 1 },
          total: { $sum: '$amount' }
        }
      }
    ]);

    const affiliateStatsAgg = await User.aggregate([
      { $match: { isAffiliate: true } },
      {
        $group: {
          _id: null,
          affiliates: { $sum: 1 },
          totalPendingPayout: { $sum: { $ifNull: ['$affiliateStats.pendingPayout', 0] } },
          totalAffiliateBalance: { $sum: { $ifNull: ['$affiliateStats.affiliateBalance', 0] } },
          totalTrackedDeposits: { $sum: { $ifNull: ['$affiliateStats.totalDeposits', 0] } },
          totalTrackedLosses: { $sum: { $ifNull: ['$affiliateStats.totalLosses', 0] } },
          totalReferredUsers: { $sum: { $ifNull: ['$affiliateStats.referredUsers', 0] } }
        }
      }
    ]);

    const referralStatsAgg = await Referral.aggregate([
      {
        $group: {
          _id: null,
          totalReferrals: { $sum: 1 },
          totalDeposits: { $sum: '$depositTotal' },
          totalLosses: { $sum: '$lossTotal' },
          totalCommission: { $sum: '$commissionEarned' }
        }
      }
    ]);

    const topAffiliates = await Referral.aggregate([
      {
        $group: {
          _id: '$affiliate',
          referredUsers: { $sum: 1 },
          totalDeposits: { $sum: '$depositTotal' },
          totalLosses: { $sum: '$lossTotal' },
          totalCommission: { $sum: '$commissionEarned' }
        }
      },
      { $sort: { totalCommission: -1 } },
      { $limit: 5 },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'affiliate'
        }
      },
      { $unwind: '$affiliate' },
      {
        $project: {
          _id: 0,
          affiliateId: '$_id',
          username: '$affiliate.username',
          email: '$affiliate.email',
          promoCode: '$affiliate.promoCode',
          referredUsers: 1,
          totalDeposits: 1,
          totalLosses: 1,
          totalCommission: 1,
          pendingPayout: { $ifNull: ['$affiliate.affiliateStats.pendingPayout', 0] }
        }
      }
    ]);

    const affiliateStats = affiliateStatsAgg[0] || {};
    const referralStats = referralStatsAgg[0] || {};

    res.json({
      totalUsers,
      activeUsers,
      totalBets,
      totalTransactions,
      totalBalance,
      pendingDeposits,
      todayRegistrations,
      todayTransactions: todayTransactionStats,
      affiliateSummary: {
        affiliates: affiliateStats.affiliates || 0,
        totalReferredUsers: affiliateStats.totalReferredUsers || 0,
        totalTrackedDeposits: affiliateStats.totalTrackedDeposits || 0,
        totalTrackedLosses: affiliateStats.totalTrackedLosses || 0,
        totalAffiliateBalance: affiliateStats.totalAffiliateBalance || 0,
        totalPendingPayout: affiliateStats.totalPendingPayout || 0,
        totalReferrals: referralStats.totalReferrals || 0,
        totalReferralDeposits: referralStats.totalDeposits || 0,
        totalReferralLosses: referralStats.totalLosses || 0,
        totalReferralCommission: referralStats.totalCommission || 0
      },
      topAffiliates
    });
  } catch (error) {
    console.error('Dashboard stats error:', error);
    res.status(500).json({ error: 'Failed to fetch dashboard statistics' });
  }
});

// Pending deposit transactions
router.get('/transactions/pending', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const transactions = await Transaction.find({ type: 'deposit', status: 'pending' })
      .populate('user', 'username email balance')
      .sort({ createdAt: -1 })
      .limit(50);

    res.json({ transactions });
  } catch (error) {
    console.error('Pending transactions error:', error);
    res.status(500).json({ error: 'Failed to fetch pending transactions' });
  }
});

// Pending withdrawal transactions
router.get('/transactions/pending-withdrawals', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const transactions = await Transaction.find({ type: 'withdrawal', status: 'pending' })
      .populate('user', 'username email balance phone')
      .sort({ createdAt: -1 })
      .limit(50);

    res.json({ transactions });
  } catch (error) {
    console.error('Pending withdrawals error:', error);
    res.status(500).json({ error: 'Failed to fetch pending withdrawals' });
  }
});

// Detailed affiliate data with referrals
router.get('/affiliates', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const referrals = await Referral.find()
      .populate('affiliate', 'username email promoCode affiliateStats')
      .populate('referredUser', 'username balance email createdAt');

    const affiliatesMap = new Map();

    referrals.forEach(ref => {
      if (!ref.affiliate) {
        return;
      }

      const affiliateId = ref.affiliate._id.toString();
      if (!affiliatesMap.has(affiliateId)) {
        affiliatesMap.set(affiliateId, {
          _id: affiliateId,
          username: ref.affiliate.username,
          email: ref.affiliate.email,
          promoCode: ref.affiliate.promoCode,
          totalDeposits: 0,
          totalLosses: 0,
          totalCommission: 0,
          pendingPayout: ref.affiliate.affiliateStats?.pendingPayout || 0,
          affiliateBalance: ref.affiliate.affiliateStats?.affiliateBalance || 0,
          referredUsers: 0,
          referredUsersList: []
        });
      }

      const affiliateEntry = affiliatesMap.get(affiliateId);
      const depositTotal = ref.depositTotal || 0;
      const lossTotal = ref.lossTotal || 0;
      const commission = depositTotal * 0.5;

      affiliateEntry.totalDeposits += depositTotal;
      affiliateEntry.totalLosses += lossTotal;
      affiliateEntry.totalCommission += commission;
      affiliateEntry.referredUsers += 1;

      affiliateEntry.referredUsersList.push({
        username: ref.referredUser?.username || 'Unknown',
        email: ref.referredUser?.email || null,
        totalDeposits: depositTotal,
        totalLosses: lossTotal,
        joinedAt: ref.joinedAt
      });
    });

    const affiliates = Array.from(affiliatesMap.values()).sort((a, b) => b.totalDeposits - a.totalDeposits);

    res.json({ affiliates });

  } catch (error) {
    console.error('Affiliate list error:', error);
    res.status(500).json({ error: 'Failed to fetch affiliates' });
  }
});

// Fetch latest users
router.get('/users', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const users = await User.find()
      .select('-password')
      .sort({ lastActivityAt: -1, createdAt: -1 }) // Sort by activity first
      .limit(100);

    res.json({ users });
  } catch (error) {
    console.error('List users error:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// Search users
router.get(
  '/users/search',
  authenticateToken,
  requireAdmin,
  [query('q').trim().notEmpty().withMessage('Search query is required')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: 'Validation failed', details: errors.array() });
      }

      const searchTerm = req.query.q;
      const regex = new RegExp(searchTerm, 'i');

      const users = await User.find({
        $or: [
          { username: regex },
          { email: regex },
          { phone: regex },
          { userId: regex }
        ]
      })
        .select('-password')
        .limit(50);

      res.json({ users });
    } catch (error) {
      console.error('Search users error:', error);
      res.status(500).json({ error: 'Failed to search users' });
    }
  }
);

// Get single user details
router.get('/users/:userId', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.params.userId).select('-password');
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Get referrals
    const referrals = await Referral.find({ affiliate: user._id })
      .populate('referredUser', 'username email balance createdAt lastActivityAt')
      .sort({ joinedAt: -1 });

    res.json({ user, referrals });
  } catch (error) {
    console.error('Get user details error:', error);
    res.status(500).json({ error: 'Failed to fetch user details' });
  }
});

// Get user transactions
router.get('/users/:userId/transactions', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const transactions = await Transaction.find({ user: req.params.userId })
      .sort({ createdAt: -1 })
      .limit(50);
    res.json({ transactions });
  } catch (error) {
    console.error('Get user transactions error:', error);
    res.status(500).json({ error: 'Failed to fetch user transactions' });
  }
});

// Toggle user active status
router.post('/users/:userId/toggle-status', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.params.userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    user.isActive = !user.isActive;
    await user.save();

    await sendTelegramNotification(
      `⚠️ User status changed\n\nUser: ${user.username}\nStatus: ${user.isActive ? 'Activated' : 'Deactivated'}\nTime: ${new Date().toISOString()}`
    );

    res.json({
      message: `User ${user.isActive ? 'activated' : 'deactivated'} successfully`,
      user: {
        id: user._id,
        username: user.username,
        isActive: user.isActive
      }
    });
  } catch (error) {
    console.error('Toggle user status error:', error);
    res.status(500).json({ error: 'Failed to toggle user status' });
  }
});

// Manual balance adjustments
router.post('/users/:userId/balance', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { amount, type, description } = req.body;

    if (!amount || !type || !description) {
      return res.status(400).json({ error: 'Amount, type, and description are required' });
    }

    const numericAmount = Number(amount);
    if (Number.isNaN(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ error: 'Amount must be a positive number' });
    }

    // Detect identifier type and query accordingly
    const identifier = req.params.userId;
    let user;

    if (identifier.includes('@')) {
      // Email
      user = await User.findOne({ email: identifier });
    } else if (identifier.startsWith('CB')) {
      // Custom userId
      user = await User.findOne({ userId: identifier });
    } else {
      // Try as ObjectId
      try {
        user = await User.findById(identifier);
      } catch (e) {
        return res.status(400).json({ error: 'Invalid user identifier' });
      }
    }

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const balanceBefore = user.balance;
    let balanceAfter = balanceBefore;

    if (type === 'add') {
      balanceAfter += numericAmount;
    } else if (type === 'subtract') {
      if (balanceBefore < numericAmount) {
        return res.status(400).json({ error: 'Insufficient user balance' });
      }
      balanceAfter -= numericAmount;
    } else {
      return res.status(400).json({ error: 'Invalid balance adjustment type' });
    }

    user.balance = balanceAfter;
    await user.save();

    // Emit balance update via socket
    try {
      const io = req.app.get('socketio');
      if (io) {
        io.to(`user:${user.username}`).emit('balance-update', {
          newBalance: Number(balanceAfter)
        });
        console.log(`📡 WebSocket manual balance-update emitted for user:${user.username} -> ${balanceAfter}`);
      }
    } catch (err) {
      console.error('❌ Failed to emit balance update:', err);
    }

    const transaction = await Transaction.create({
      user: user._id,
      type: type === 'add' ? 'bonus' : 'withdrawal',
      amount: numericAmount,
      balanceBefore,
      balanceAfter,
      status: 'completed',
      description,
      processedBy: req.user.id,
      processedAt: new Date(),
      metadata: { source: 'admin-panel' }
    });

    await sendSlackMessage(
      process.env.SLACK_WEBHOOK_ADMIN_BALANCE,
      `:money_with_wings: *Admin Balance Update*\nUser: ${user.username}\nAction: ${type === 'add' ? 'Credit' : 'Debit'}\nAmount: KES ${numericAmount}\nNew Balance: KES ${balanceAfter}\nDescription: ${description}\nAdmin: ${req.user.username || req.user.email}`
    );

    res.json({
      message: 'Balance updated successfully',
      user: {
        id: user._id,
        balance: balanceAfter
      },
      transaction
    });
  } catch (error) {
    console.error('Balance update error:', error);
    res.status(500).json({ error: 'Failed to update balance' });
  }
});

// Bulk cancel all pending deposits
router.post('/transactions/cancel-all-pending-deposits', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const transactions = await Transaction.find({ type: 'deposit', status: 'pending' });

    if (transactions.length === 0) {
      return res.json({ cancelled: 0, message: 'No pending deposits to cancel' });
    }

    // Cancel all pending deposits
    const result = await Transaction.updateMany(
      { type: 'deposit', status: 'pending' },
      {
        status: 'cancelled',
        'metadata.cancelReason': 'Bulk cancelled by admin',
        'metadata.cancelledAt': new Date(),
        processedBy: req.user.id,
        processedAt: new Date()
      }
    );

    await sendSlackMessage(
      process.env.SLACK_WEBHOOK_ADMIN_BALANCE,
      `:warning: *Bulk Deposit Cancellation*\nAdmin: ${req.user.username || req.user.email}\nCancelled: ${result.modifiedCount} deposits\nTime: ${new Date().toISOString()}`
    );

    await sendTelegramNotification(
      `⚠️ Bulk Deposit Cancellation\n\nAdmin: ${req.user.username || req.user.email}\nCancelled: ${result.modifiedCount} deposits\nTime: ${new Date().toISOString()}`
    );

    res.json({
      cancelled: result.modifiedCount,
      message: `Successfully cancelled ${result.modifiedCount} pending deposits`
    });
  } catch (error) {
    console.error('Bulk cancel deposits error:', error);
    res.status(500).json({ error: 'Failed to cancel pending deposits' });
  }
});

// Bulk cancel all pending withdrawals (with refund)
router.post('/transactions/cancel-all-pending-withdrawals', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const transactions = await Transaction.find({ type: 'withdrawal', status: 'pending' }).populate('user');

    if (transactions.length === 0) {
      return res.json({ cancelled: 0, message: 'No pending withdrawals to cancel' });
    }

    let cancelledCount = 0;
    const bulkOps = [];

    for (const tx of transactions) {
      if (!tx.user) continue;

      // Refund the balance to user
      tx.user.balance += tx.amount;
      await tx.user.save();

      // Emit balance update via socket
      try {
        const io = req.app.get('socketio');
        if (io) {
          io.to(`user:${tx.user.username}`).emit('balance-update', {
            newBalance: Number(tx.user.balance)
          });
        }
      } catch (err) {
        console.error('❌ Failed to emit bulk balance update:', err);
      }

      bulkOps.push({
        updateOne: {
          filter: { _id: tx._id },
          update: {
            status: 'cancelled',
            'metadata.cancelReason': 'Bulk cancelled by admin - balance refunded',
            'metadata.cancelledAt': new Date(),
            processedBy: req.user.id,
            processedAt: new Date()
          }
        }
      });

      cancelledCount++;
    }

    // Bulk update transactions
    if (bulkOps.length > 0) {
      await Transaction.bulkWrite(bulkOps);
    }

    await sendSlackMessage(
      process.env.SLACK_WEBHOOK_ADMIN_BALANCE,
      `:warning: *Bulk Withdrawal Cancellation*\nAdmin: ${req.user.username || req.user.email}\nCancelled: ${cancelledCount} withdrawals\nTotal Refunded: KES ${transactions.reduce((sum, tx) => sum + tx.amount, 0).toFixed(2)}\nTime: ${new Date().toISOString()}`
    );

    await sendTelegramNotification(
      `⚠️ Bulk Withdrawal Cancellation\n\nAdmin: ${req.user.username || req.user.email}\nCancelled: ${cancelledCount} withdrawals\nTotal Refunded: KES ${transactions.reduce((sum, tx) => sum + tx.amount, 0).toFixed(2)}\nTime: ${new Date().toISOString()}`
    );

    res.json({
      cancelled: cancelledCount,
      message: `Successfully cancelled ${cancelledCount} pending withdrawals and refunded balances`
    });
  } catch (error) {
    console.error('Bulk cancel withdrawals error:', error);
    res.status(500).json({ error: 'Failed to cancel pending withdrawals' });
  }
});

// ==================== SELAR TOP-UP TIER MANAGEMENT ====================

// Validate a Selar product link: must be https and hosted on selar.co/selar.com (subdomains allowed)
const isValidSelarLink = (link) => {
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return host === 'selar.co' || host === 'selar.com' ||
      host.endsWith('.selar.co') || host.endsWith('.selar.com');
  } catch (e) {
    return false;
  }
};

const toBool = (v) => v === true || v === 'true' || v === 1 || v === '1';

// Normalize + validate a prices map { KES: 650 } -> returns { prices } or { error }
const normalizeTierPrices = (rawPrices) => {
  const prices = {};
  if (rawPrices == null) return { prices };
  if (typeof rawPrices !== 'object' || Array.isArray(rawPrices)) {
    return { error: 'prices must be an object of currency code -> amount' };
  }
  for (const [rawKey, rawValue] of Object.entries(rawPrices)) {
    const code = String(rawKey).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) {
      return { error: `Invalid currency code '${rawKey}' (use 3-letter codes e.g. KES)` };
    }
    const amount = Number(rawValue);
    if (Number.isNaN(amount) || amount <= 0) {
      return { error: `Price for ${code} must be a positive number` };
    }
    prices[code] = amount;
  }
  return { prices };
};

// List all top-up tiers
router.get('/topup-tiers', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const tiers = await TopupTier.find().sort({ sortOrder: 1, usdAmount: 1 });
    res.json({ success: true, tiers });
  } catch (error) {
    console.error('List topup tiers error:', error);
    res.status(500).json({ error: 'Failed to fetch top-up tiers' });
  }
});

// Create a top-up tier
router.post('/topup-tiers',
  authenticateToken,
  requireAdmin,
  [
    body('label').trim().notEmpty().withMessage('Label is required'),
    body('usdAmount').isFloat({ gt: 0 }).withMessage('usdAmount must be greater than 0'),
    body('link').trim().notEmpty().withMessage('link is required'),
    body('sortOrder').optional().isNumeric().withMessage('sortOrder must be a number'),
    body('active').optional().isBoolean().withMessage('active must be a boolean')
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: 'Validation failed', details: errors.array() });
      }

      const { label, usdAmount, link, prices, active, sortOrder } = req.body;

      if (!isValidSelarLink(link)) {
        return res.status(400).json({ error: 'link must be a valid https:// URL on selar.co or selar.com' });
      }

      const normalized = normalizeTierPrices(prices);
      if (normalized.error) {
        return res.status(400).json({ error: normalized.error });
      }

      const tier = new TopupTier({
        label: label.trim(),
        usdAmount: Number(usdAmount),
        link: link.trim(),
        prices: normalized.prices,
        active: active !== undefined ? toBool(active) : true,
        sortOrder: sortOrder !== undefined ? Number(sortOrder) : 0
      });
      await tier.save();

      res.status(201).json({ success: true, tier });
    } catch (error) {
      console.error('Create topup tier error:', error);
      res.status(500).json({ error: 'Failed to create top-up tier' });
    }
  }
);

// Update a top-up tier
router.put('/topup-tiers/:id',
  authenticateToken,
  requireAdmin,
  [
    body('label').optional().trim().notEmpty().withMessage('Label cannot be empty'),
    body('usdAmount').optional().isFloat({ gt: 0 }).withMessage('usdAmount must be greater than 0'),
    body('link').optional().trim().notEmpty().withMessage('link cannot be empty'),
    body('sortOrder').optional().isNumeric().withMessage('sortOrder must be a number'),
    body('active').optional().isBoolean().withMessage('active must be a boolean')
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: 'Validation failed', details: errors.array() });
      }

      const tier = await TopupTier.findById(req.params.id);
      if (!tier) {
        return res.status(404).json({ error: 'Top-up tier not found' });
      }

      const { label, usdAmount, link, prices, active, sortOrder } = req.body;

      if (label !== undefined) tier.label = label.trim();
      if (usdAmount !== undefined) tier.usdAmount = Number(usdAmount);
      if (link !== undefined) {
        if (!isValidSelarLink(link)) {
          return res.status(400).json({ error: 'link must be a valid https:// URL on selar.co or selar.com' });
        }
        tier.link = link.trim();
      }
      if (prices !== undefined) {
        const normalized = normalizeTierPrices(prices);
        if (normalized.error) {
          return res.status(400).json({ error: normalized.error });
        }
        tier.prices = normalized.prices;
      }
      if (active !== undefined) tier.active = toBool(active);
      if (sortOrder !== undefined) tier.sortOrder = Number(sortOrder);

      await tier.save();
      res.json({ success: true, tier });
    } catch (error) {
      console.error('Update topup tier error:', error);
      res.status(500).json({ error: 'Failed to update top-up tier' });
    }
  }
);

// Delete a top-up tier
router.delete('/topup-tiers/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const tier = await TopupTier.findByIdAndDelete(req.params.id);
    if (!tier) {
      return res.status(404).json({ error: 'Top-up tier not found' });
    }
    res.json({ success: true, message: 'Top-up tier deleted' });
  } catch (error) {
    console.error('Delete topup tier error:', error);
    res.status(500).json({ error: 'Failed to delete top-up tier' });
  }
});

module.exports = router;