"use client";

import dynamic from "next/dynamic";

const Admin = dynamic(() => import("./Admin"), { ssr: false, loading: () => <div className="boot">LOADING…</div> });

export default function AdminRoot() {
  return <Admin />;
}
