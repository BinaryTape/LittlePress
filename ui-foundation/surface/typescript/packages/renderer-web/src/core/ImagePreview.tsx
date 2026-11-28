/**
 * A tappable `lp.image`: with `preview` it opens the renderer's own viewer, with `tapAction` it
 * runs that action (a Host event from an answer). The viewer is a native modal `<dialog>`: the
 * page behind it is inert, Tab stays inside, Esc closes it, and focus returns to the image.
 * Compose and SwiftUI draw the same viewer (`ui-foundation/surface/contracts/fixtures/renderer/carousel.json`).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LucideIcon } from "./LucideIcon.tsx";
import type { ActionClickHandler, RenderContext } from "./context.ts";
import { CoreMedia, type CoreMediaProps, type CoreMediaValue } from "./CoreMedia.tsx";
import { useSurfaceImage } from "./useSurfaceImage.ts";

export const imagePreviewCopy = {
  open: "Open preview",
  close: "Close preview",
  /** The name of a tappable image with neither alt text nor a caption. */
  action: "Open image",
} as const;

/** What a tappable image is called: its alt text, else its caption, else `imagePreviewCopy.action`. */
export function tappableImageName(alt: string, caption?: string | null): string {
  return alt.trim() || caption?.trim() || imagePreviewCopy.action;
}

export type ImagePreviewProps = {
  /** The image as drawn in the answer. */
  children: ReactNode;
  url?: string;
  alt: string;
  caption?: string | null;
  /** While the answer streams, the image cannot be tapped. */
  locked: boolean;
  /** Render context so preview and thumbnail share the same Host `images` / `imageLoader` decision. */
  context?: RenderContext;
  /** Optional media descriptor rendered with the same resolved `src` as the preview dialog. */
  media?: CoreMediaValue;
  ratio?: CoreMediaProps["ratio"];
};

/** The words under the image in the viewer: its caption, or else its alt text. */
export function imagePreviewText(alt: string, caption?: string | null): string {
  return caption?.trim() || alt.trim();
}

export function ImagePreview({ children, url, alt, caption, locked, context, media, ratio }: ImagePreviewProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const text = imagePreviewText(alt, caption);
  const { src: resolvedUrl, onError } = useSurfaceImage(url, context, { streaming: locked });

  useEffect(() => {
    if (!resolvedUrl && open) setOpen(false);
  }, [resolvedUrl, open]);

  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    if (typeof element.showModal === "function" && !element.open) element.showModal();
    return () => {
      if (element.open) element.close();
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    // The dialog unmounts; the reader goes back to the image they opened.
    queueMicrotask(() => trigger.current?.focus());
  };

  const renderedThumbnail = media
    ? <CoreMedia media={media} ratio={ratio} context={context} streaming={locked} resolvedSrc={resolvedUrl} onImageError={onError} />
    : children;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="lp-image-button"
        data-preview="true"
        aria-haspopup="dialog"
        aria-label={alt.trim() || caption?.trim()
          ? `${tappableImageName(alt, caption)}, ${imagePreviewCopy.open.toLowerCase()}`
          : imagePreviewCopy.open}
        disabled={locked || !resolvedUrl}
        onClick={() => { if (!locked && resolvedUrl) setOpen(true); }}
      >
        {renderedThumbnail}
      </button>
      {open && resolvedUrl ? (
        <dialog
          ref={dialog}
          className="lp-image-preview"
          aria-label={text || imagePreviewCopy.open}
          // Esc fires `cancel`; the dialog then closes, and so does this state.
          onClose={close}
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
          onClick={(event) => {
            // A click on the backdrop lands on the dialog itself, outside its content.
            if (event.target === event.currentTarget) close();
          }}
        >
          <figure className="lp-image-preview-body">
            <img src={resolvedUrl} alt={alt} referrerPolicy="no-referrer" onError={onError} />
            {text ? <figcaption className="lp-image-preview-caption">{text}</figcaption> : null}
          </figure>
          <button type="button" className="lp-image-preview-close" aria-label={imagePreviewCopy.close} onClick={close} autoFocus>
            <LucideIcon name="x" size="md" />
          </button>
        </dialog>
      ) : null}
    </>
  );
}

/** An image whose tap runs its `tapAction`, such as a Host event, as a button would. */
export function ImageAction({ children, alt, caption, activate, locked }: {
  children: ReactNode;
  alt: string;
  caption?: string | null;
  activate: ActionClickHandler | undefined;
  locked: boolean;
}) {
  const disabled = !activate || activate.disabled === true || locked;
  return (
    <button
      type="button"
      className="lp-image-button"
      data-action="true"
      // Never nameless: an answer requires alt text or a caption, and anything else gets a default.
      aria-label={tappableImageName(alt, caption)}
      aria-disabled={disabled || undefined}
      aria-busy={activate?.pending || undefined}
      disabled={disabled}
      onClick={disabled ? undefined : activate}
    >
      {children}
    </button>
  );
}
