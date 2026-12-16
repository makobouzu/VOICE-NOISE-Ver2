"use client";

import dynamic from "next/dynamic";

// three.js / Web Audio / Firebase are browser-only
const App = dynamic(() => import("./App"), {
  ssr: false,
  loading: () => <div className="boot">INITIALISING SIGNAL…</div>,
});

export default function ClientRoot() {
  return <App />;
}
