const mongoose = require('mongoose');

const topupTierSchema = new mongoose.Schema({
  label: {
    type: String,
    required: true
  },
  usdAmount: {
    type: Number,
    required: true,
    min: [0.0000001, 'USD amount must be greater than 0'],
    validate: {
      validator: function (v) {
        return typeof v === 'number' && v > 0;
      },
      message: 'USD amount must be greater than 0'
    }
  },
  link: {
    type: String,
    required: true
  },
  // Map of 3-letter currency code -> local price (e.g. KES: 650)
  prices: {
    type: Map,
    of: Number,
    default: {}
  },
  active: {
    type: Boolean,
    default: true
  },
  sortOrder: {
    type: Number,
    default: 0
  }
}, {
  timestamps: true
});

module.exports = mongoose.model('TopupTier', topupTierSchema);
