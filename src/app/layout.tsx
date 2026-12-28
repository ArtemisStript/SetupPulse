import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'SetupPulse — Сверка крипто-сетапов в реальном времени',
  description: 'Количественная проверка условий входа по рыночным данным Binance',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru" className="dark">
      <body className="min-h-screen bg-bg-primary text-slate-200 antialiased">{children}</body>
    </html>
  );
}