import Link from 'next/link';
import { ShieldCheck, Lock, Database, CreditCard, Globe, KeyRound, ArrowLeft } from 'lucide-react';

export const metadata = {
  title: 'Privacy & Data Security Policy | Inventory & POS System',
  description: 'How Inventory & POS System stores, encrypts, and protects your store data.',
};

export default function PrivacyPolicyPage() {
  return (
    <main className="min-h-screen bg-[#0a0a0a] text-gray-100 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl mx-auto space-y-8">
        <div>
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-xs font-semibold text-gray-400 hover:text-white transition-colors mb-6"
          >
            <ArrowLeft className="w-4 h-4" /> Back to App
          </Link>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-bold mb-4">
            <ShieldCheck className="w-4 h-4" /> Privacy &amp; Data Security
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">
            Privacy &amp; Data Security Policy
          </h1>
          <p className="text-sm text-gray-400 mt-2">
            Last updated: December 17, 2026 &middot; Shufelt Designs LLC
          </p>
        </div>

        <section className="bg-gray-900/60 border border-gray-800 rounded-2xl p-6 space-y-3">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Database className="w-5 h-5 text-blue-400" />
            1. Local-First Data Ownership
          </h2>
          <p className="text-sm text-gray-300 leading-relaxed">
            Inventory &amp; POS System is built around a local-first architecture. Your inventory catalog, photos, categories, store profiles, and sales records are stored directly inside your own server or device database (<code className="text-gray-200">USER_DATA_PATH</code>). We do not sell, rent, or harvest your inventory or sales data, and there is no hidden analytics or third-party ad tracking built into the application.
          </p>
        </section>

        <section className="bg-gray-900/60 border border-gray-800 rounded-2xl p-6 space-y-3">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Lock className="w-5 h-5 text-emerald-400" />
            2. Encryption at Rest &amp; Password Hashing
          </h2>
          <ul className="list-disc list-inside text-sm text-gray-300 space-y-2 leading-relaxed">
            <li>
              <strong className="text-white">Passwords:</strong> Account passwords are never stored in plain text. Every password is salted and hashed one-way with <code className="text-gray-200">bcrypt</code>.
            </li>
            <li>
              <strong className="text-white">API Keys &amp; Credentials:</strong> Stored third-party API keys (eBay, Google Vision, Discogs, PriceCharting, SearXNG), SMTP email passwords, payment gateway keys, Cloudflare Tunnel tokens, and Two-Factor Authentication (2FA) secrets are encrypted at rest in SQLite using <strong className="text-white">AES-256-GCM</strong> with an environment-level key stored outside the database file.
            </li>
            <li>
              <strong className="text-white">Sessions:</strong> User login sessions use signed/encrypted HTTP-only cookies.
            </li>
          </ul>
        </section>

        <section className="bg-gray-900/60 border border-gray-800 rounded-2xl p-6 space-y-3">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <CreditCard className="w-5 h-5 text-purple-400" />
            3. Payment &amp; Card Information
          </h2>
          <p className="text-sm text-gray-300 leading-relaxed">
            We <strong className="text-white">never store credit card numbers, CVVs, or full cardholder data</strong> in the application database. When card checkout is enabled, card entry is handled directly by your configured payment processor (Stripe Terminal, Square, or PayPal), and the database records only the transaction reference ID, receipt number, amount, and payment status.
          </p>
        </section>

        <section className="bg-gray-900/60 border border-gray-800 rounded-2xl p-6 space-y-3">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Globe className="w-5 h-5 text-cyan-400" />
            4. External Lookup Services
          </h2>
          <p className="text-sm text-gray-300 leading-relaxed">
            When you scan a barcode, upload an item photo for identification, or run a market-value refresh, only the item title, barcode, or image needed for that lookup is sent to the external providers you enable in Settings (such as PriceCharting, Discogs, eBay, Google Vision, Wikipedia, or your own SearXNG instance).
          </p>
        </section>

        <section className="bg-gray-900/60 border border-gray-800 rounded-2xl p-6 space-y-3">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-amber-400" />
            5. Backups, Retention &amp; Deletion
          </h2>
          <p className="text-sm text-gray-300 leading-relaxed">
            Administrators have full control over data retention and can export portable backups, restore databases, or permanently delete all inventory items and uploaded photos at any time from the Settings panel. For questions or support, contact{' '}
            <a href="mailto:support@shufeltdesigns.com" className="text-blue-400 hover:underline">
              support@shufeltdesigns.com
            </a>.
          </p>
        </section>
      </div>
    </main>
  );
}
