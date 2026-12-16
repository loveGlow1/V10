"use client";

import React, { useEffect, useState } from "react";
import { createSupabaseBrowserClient, isSupabaseConfigured } from "@/lib/supabase";
import { readAvatarUrl } from "@/lib/avatar";

/**
 * The picture the signed-in account has chosen, or null.
 *
 * It follows the account: when settings saves or removes a picture the session
 * reports a USER_UPDATED, and every avatar on screen (the header, the drawer,
 * settings) changes with it, without a reload.
 */
export function useAccountAvatar(): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let cancelled = false;
    const supabase = createSupabaseBrowserClient();

    supabase.auth
      .getUser()
      .then(({ data: { user } }) => {
        if (!cancelled && user) setUrl(readAvatarUrl(user.user_metadata));
      })
      .catch(() => {
        // No picture rather than someone else's.
      });

    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "USER_UPDATED" || event === "SIGNED_IN") setUrl(readAvatarUrl(session?.user?.user_metadata));
      if (event === "SIGNED_OUT") setUrl(null);
    });

    return () => {
      cancelled = true;
      listener.subscription.unsubscribe();
    };
  }, []);

  return url;
}

/**
 * A round account picture, or the account's initial when there is none (or the
 * picture will not load). `className` carries the size and the text size.
 */
export default function AccountAvatar({
  url,
  initial,
  className,
}: {
  url: string | null;
  initial: string;
  className: string;
}) {
  const [failed, setFailed] = useState(false);

  // A new picture gets a fresh try.
  useEffect(() => setFailed(false), [url]);

  if (url && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt=""
        onError={() => setFailed(true)}
        className={`${className} shrink-0 rounded-full object-cover`}
        draggable={false}
      />
    );
  }
  return (
    <span className={`${className} flex shrink-0 items-center justify-center rounded-full bg-purple-600 font-bold text-white`}>
      {initial}
    </span>
  );
}
