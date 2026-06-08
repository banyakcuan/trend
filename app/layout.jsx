import "./globals.css";

export const metadata = {
  title: "Pinned Telegram Futures Screener",
  description: "Web screen as pinned Telegram message",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
