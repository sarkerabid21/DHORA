import { useState, useEffect, useCallback } from 'react';
import { Platform } from 'react-native';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

declare global {
  interface Window {
    __dhoraDeferredPrompt?: BeforeInstallPromptEvent | null;
  }
}

export function usePwaInstall() {
  const isWeb = Platform.OS === 'web';
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIos, setIsIos] = useState(false);
  const [canPromptNative, setCanPromptNative] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);

  useEffect(() => {
    if (!isWeb || typeof window === 'undefined') return;

    const standalone =
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      (window.navigator as any)?.standalone === true;
    setIsInstalled(Boolean(standalone));

    const ua = window.navigator.userAgent || '';
    setIsIos(/iphone|ipad|ipod/i.test(ua));

    if (window.__dhoraDeferredPrompt) {
      setCanPromptNative(true);
    }

    const onInstallable = () => {
      setCanPromptNative(Boolean(window.__dhoraDeferredPrompt));
    };

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      window.__dhoraDeferredPrompt = e as BeforeInstallPromptEvent;
      setCanPromptNative(true);
    };

    const onInstalled = () => {
      window.__dhoraDeferredPrompt = null;
      setCanPromptNative(false);
      setIsInstalled(true);
      setShowGuideModal(false);
    };

    window.addEventListener('dhora-pwa-installable', onInstallable);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('dhora-pwa-installed', onInstalled);
    window.addEventListener('appinstalled', onInstalled);

    return () => {
      window.removeEventListener('dhora-pwa-installable', onInstallable);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('dhora-pwa-installed', onInstalled);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [isWeb]);

  const triggerInstall = useCallback(async () => {
    if (!isWeb || typeof window === 'undefined') return;

    const deferred = window.__dhoraDeferredPrompt;
    if (deferred) {
      try {
        await deferred.prompt();
        const choice = await deferred.userChoice;
        if (choice.outcome === 'accepted') {
          window.__dhoraDeferredPrompt = null;
          setCanPromptNative(false);
          setIsInstalled(true);
        }
        return;
      } catch (err) {
        console.warn('[DHORA PWA] Prompt failed:', err);
      }
    }

    setShowGuideModal(true);
  }, [isWeb]);

  return {
    isWeb,
    isInstalled,
    isIos,
    canPromptNative,
    showGuideModal,
    setShowGuideModal,
    triggerInstall,
  };
}
