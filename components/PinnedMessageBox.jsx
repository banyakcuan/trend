"use client";

export default function PinnedMessageBox({ title, text }) {
  return (
    <section className="pinBox">
      <div className="pinHeader">
        <span>📌</span>
        <strong>{title}</strong>
        <em>edited</em>
      </div>
      <pre className="pinText" suppressHydrationWarning>{text || "⏳ Loading…"}</pre>
    </section>
  );
}
