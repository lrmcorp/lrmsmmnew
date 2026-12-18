// Make an existing LRMsmm member an Owner, from the server only. Usage on the VPS:
//   docker exec -i lrmsmmnew-app-1 node --no-warnings scripts/promote-owner.js superadmin@hrgroup.id
// Changes nothing else, prints no secrets, and is recorded in the Audit Log.
import { one, run } from '../src/db.js';
import { audit } from '../src/services/audit.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
  console.error('Usage: node scripts/promote-owner.js <email>');
  process.exit(1);
}
const u = one('SELECT id, email, role FROM users WHERE lower(email)=?', email);
if (!u) {
  console.error('No LRMsmm member with that email. Sign in once with HR Group first, then run this again.');
  process.exit(1);
}
if (u.role === 'owner') {
  console.log(`${u.email} is already an Owner. Nothing changed.`);
  process.exit(0);
}
run("UPDATE users SET role='owner' WHERE id=?", u.id);
audit({ via: 'system' }, 'user.update', 'user', u.id, { email: u.email, role: 'owner', from: u.role, by: 'server script' });
console.log(`${u.email} is now an Owner (was ${u.role === 'chat_admin' ? 'Admin' : u.role}). Sign out and sign in again to see the Owner menu.`);
