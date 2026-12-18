"use client";

import { useEffect, useRef, useState } from "react";
import { firebaseEnabled } from "@/lib/firebase";
import { Outbox, type OutboxStatus } from "@/lib/outbox";
import { uploadRecording } from "@/lib/recordings";

/**
 * The on-device outbox for the lifetime of the page: started once, retried in the background,
 * with its status for the UI. `onUploaded` fires for every recording that goes up.
 */
export function useOutbox(onUploaded: (id: string) => void) {
  const outboxRef = useRef<Outbox | null>(null);
  const [outbox, setOutbox] = useState<OutboxStatus>({ pending: 0, limitedUntil: null, lastError: null });
  const cb = useRef(onUploaded);
  cb.current = onUploaded;

  useEffect(() => {
    if (!firebaseEnabled) return;
    const ob = new Outbox(uploadRecording);
    ob.onChange = setOutbox;
    ob.onUploaded = (id) => cb.current(id);
    outboxRef.current = ob;
    ob.start();
    return () => {
      ob.stop();
      outboxRef.current = null;
    };
  }, []);

  return { outbox, outboxRef };
}
