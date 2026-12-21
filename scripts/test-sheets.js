import 'dotenv/config';
import {
  getRooms,
  getBookings,
  getCustomers,
  getPricingRules,
  getTransactions,
} from '../src/services/sheets.js';

async function main() {
  console.log('Đang kiểm tra kết nối Google Sheets...');

  const [rooms, bookings, customers, pricingRules] = await Promise.all([
    getRooms(),
    getBookings(),
    getCustomers(),
    getPricingRules(),
  ]);

  console.log(`✔ ROOMS: ${rooms.length} dòng`);
  console.log(`✔ BOOKINGS: ${bookings.length} dòng`);
  console.log(`✔ CUSTOMERS: ${customers.length} dòng`);
  console.log(`✔ PRICING_RULES: ${pricingRules.length} dòng`);

  try {
    const transactions = await getTransactions();
    console.log(`✔ TRANSACTIONS: ${transactions.length} dòng`);
  } catch (err) {
    console.log(`ℹ TRANSACTIONS: chưa có tab hoặc chưa đọc được (${err.message})`);
  }

  console.log('\nMẫu dữ liệu ROOMS:');
  console.log(rooms);
}

main().catch((err) => {
  console.error('Lỗi kết nối Google Sheets:', err);
  process.exit(1);
});
