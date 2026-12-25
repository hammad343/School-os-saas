/**
 * i18n dictionary — app name + boot strings (School v10).
 *
 * These three keys are used by the root layout (metadata + boot
 * splash). The login/admin/setup keys in this file are owned by the
 * admin worker (Worker D) — it extends this module, it does not
 * redefine these three keys.
 */
export const auth = {
  ur: {
    "auth.appName": "اسکول OS",
    "auth.loading": "کھل رہا ہے",
    "auth.bootSplash": "اسکول OS کھل رہا ہے…",
  },
  en: {
    "auth.appName": "School OS",
    "auth.loading": "Loading",
    "auth.bootSplash": "Opening School OS…",
  },
};
