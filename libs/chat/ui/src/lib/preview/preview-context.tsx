import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { PreviewItem } from '@chatbot/shared-util-domain';

export interface PreviewContextValue {
  readonly activeItem: PreviewItem | null;
  readonly openPreview: (item: PreviewItem) => void;
  readonly closePreview: () => void;
}

const DEFAULT_PREVIEW_CONTEXT: PreviewContextValue = {
  activeItem: null,
  openPreview: () => undefined,
  closePreview: () => undefined,
};

const PreviewProviderPresenceContext = createContext<boolean>(false);

export const PreviewContext = createContext<PreviewContextValue>(
  DEFAULT_PREVIEW_CONTEXT
);

export interface PreviewProviderProps {
  readonly initialItem?: PreviewItem | null;
  readonly activeItem?: PreviewItem | null;
  readonly openPreview?: (item: PreviewItem) => void;
  readonly closePreview?: () => void;
  readonly children: ReactNode;
}

export function PreviewProvider({
  initialItem = null,
  activeItem: activeItemProp,
  openPreview: openPreviewProp,
  closePreview: closePreviewProp,
  children,
}: PreviewProviderProps) {
  const [internalItem, setInternalItem] = useState<PreviewItem | null>(
    initialItem
  );

  const activeItem =
    activeItemProp !== undefined ? activeItemProp : internalItem;

  const openPreview = useCallback(
    (item: PreviewItem) => {
      if (openPreviewProp) {
        openPreviewProp(item);
      } else {
        setInternalItem(item);
      }
    },
    [openPreviewProp]
  );

  const closePreview = useCallback(() => {
    if (closePreviewProp) {
      closePreviewProp();
    } else {
      setInternalItem(null);
    }
  }, [closePreviewProp]);

  const value = useMemo<PreviewContextValue>(
    () => ({
      activeItem,
      openPreview,
      closePreview,
    }),
    [activeItem, openPreview, closePreview]
  );

  return (
    <PreviewProviderPresenceContext.Provider value={true}>
      <PreviewContext.Provider value={value}>
        {children}
      </PreviewContext.Provider>
    </PreviewProviderPresenceContext.Provider>
  );
}

export function usePreview(): PreviewContextValue {
  return useContext(PreviewContext);
}

export function useHasPreviewProvider(): boolean {
  return useContext(PreviewProviderPresenceContext);
}
