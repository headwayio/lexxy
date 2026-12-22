import { createElement } from "../helpers/html_helper"
import { bytesToHumanSize, extractFileExtension, representationToBlobUrl } from "../helpers/storage_helper"
import AttachmentIcons from "./attachment_icons"

function attachmentIconLabel(extension) {
  return extension.slice(0, 6).toUpperCase()
}

function buildPreviewDialog({ src, blobUrl, fileName, contentType, caption, fileSize }) {
  const downloadHref = blobUrl || src

  const box = createElement("div", { className: "lexxy-preview-modal__dialog", tabIndex: -1 })
  box.appendChild(buildHeader({ downloadHref, fileName, caption, fileSize }))
  box.appendChild(buildContent({ src, blobUrl, fileName, contentType, caption }))

  const dialog = createElement("dialog", { className: "lexxy-preview-modal", ariaLabel: fileName || "File preview" })
  dialog.appendChild(box)

  dialog.addEventListener("close", close, { once: true })
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    close()
  })

  dialog.addEventListener("click", (event) => {
    if (!box.contains(event.target)) close()
  })

  dialog.addEventListener("keydown", (event) => {
    if (event.key !== " ") return
    const media = dialog.querySelector("video, audio")
    if (!media || document.activeElement?.closest("button, a")) return
    event.preventDefault()
    if (media.paused) media.play()
    else media.pause()
  })

  // Close button (inside header) dispatches a custom event we listen for here
  // so the builder owns the close implementation.
  dialog.addEventListener("lexxy:preview-modal-close", close)

  function close() {
    if (!dialog.isConnected) return
    if (dialog.open) dialog.close()
    dialog.remove()
    document.body.classList.remove("lexxy-preview-modal--open")
  }

  return { dialog, box, close }
}

function buildHeader({ downloadHref, fileName, caption, fileSize }) {
  const header = createElement("div", { className: "lexxy-preview-modal__header" })

  const ext = extractFileExtension(fileName).replace(/[^a-z0-9]/g, "")
  const icon = createElement("span", {
    className: `lexxy-preview-modal__icon attachment--${ext}`,
    textContent: attachmentIconLabel(ext)
  })

  const titleInfo = createElement("div", { className: "lexxy-preview-modal__title-info" })
  const formattedSize = fileSize ? bytesToHumanSize(Number(fileSize) || 0) : ""
  const sizeText = formattedSize ? ` · ${formattedSize}` : ""

  if (caption && caption !== fileName) {
    titleInfo.appendChild(createElement("span", { className: "lexxy-preview-modal__title", textContent: caption }))
    titleInfo.appendChild(createElement("span", { className: "lexxy-preview-modal__subtitle", textContent: fileName + sizeText }))
  } else {
    titleInfo.appendChild(createElement("span", { className: "lexxy-preview-modal__title", textContent: fileName || "File" }))
    if (formattedSize) {
      titleInfo.appendChild(createElement("span", { className: "lexxy-preview-modal__subtitle", textContent: formattedSize }))
    }
  }

  const titleGroup = createElement("div", { className: "lexxy-preview-modal__title-group" })
  titleGroup.appendChild(icon)
  titleGroup.appendChild(titleInfo)

  const downloadLink = createElement("a", {
    className: "lexxy-preview-modal__download",
    href: downloadHref,
    rel: "noopener noreferrer",
    download: fileName || ""
  })
  downloadLink.innerHTML = AttachmentIcons.download
  downloadLink.appendChild(document.createTextNode(" Download"))

  const closeButton = createElement("button", {
    className: "lexxy-preview-modal__close",
    type: "button",
    "aria-label": "Close preview"
  })
  closeButton.innerHTML = AttachmentIcons.close
  closeButton.addEventListener("click", () => closeButton.dispatchEvent(new CustomEvent("lexxy:preview-modal-close", { bubbles: true })))

  const actions = createElement("div", { className: "lexxy-preview-modal__actions" })
  actions.appendChild(downloadLink)
  actions.appendChild(closeButton)

  header.appendChild(titleGroup)
  header.appendChild(actions)
  return header
}

function buildContent({ src, blobUrl, fileName, contentType, caption }) {
  const content = createElement("div", { className: "lexxy-preview-modal__content" })
  // Use the server-rendered representation for documents, including PDFs.
  // Keep active content out of the dialog.
  const mediaSrc = blobUrl || src

  if (contentType?.startsWith("image/")) {
    content.appendChild(createElement("img", {
      className: "lexxy-preview-modal__image",
      src,
      alt: fileName || ""
    }))
  } else if (contentType?.startsWith("video/")) {
    const video = createElement("video", { className: "lexxy-preview-modal__video", controls: true })
    video.appendChild(createElement("source", { src: mediaSrc, type: contentType }))
    content.appendChild(video)
  } else if (contentType?.startsWith("audio/")) {
    const audio = createElement("audio", { className: "lexxy-preview-modal__audio", controls: true })
    audio.appendChild(createElement("source", { src: mediaSrc, type: contentType }))
    content.appendChild(audio)
  } else {
    content.appendChild(buildGenericFallback({ src: mediaSrc, fileName, caption }))
  }

  return content
}

function buildGenericFallback({ src, fileName, caption }) {
  const ext = extractFileExtension(fileName).replace(/[^a-z0-9]/g, "")
  const wrapper = createElement("div", { className: "lexxy-preview-modal__generic" })

  wrapper.appendChild(createElement("span", {
    className: `lexxy-preview-modal__generic-icon attachment--${ext}`,
    textContent: attachmentIconLabel(ext)
  }))

  wrapper.appendChild(createElement("strong", {
    textContent: (caption && caption !== fileName) ? caption : (fileName || "Unknown file")
  }))

  if (caption && caption !== fileName) {
    wrapper.appendChild(createElement("span", { className: "lexxy-preview-modal__generic-hint", textContent: fileName }))
  }

  wrapper.appendChild(createElement("span", {
    className: "lexxy-preview-modal__generic-hint",
    textContent: "No preview available for this file type"
  }))

  wrapper.appendChild(createElement("a", {
    className: "lexxy-preview-modal__generic-download",
    href: src,
    rel: "noopener noreferrer",
    download: fileName || "",
    textContent: "Download"
  }))

  return wrapper
}

function safeUrl(src) {
  if (!src || !URL.canParse(src, document.baseURI)) return
  const url = new URL(src, document.baseURI)
  if ([ "https:", "http:" ].includes(url.protocol)) return url.href
}

export function previewDetails(node) {
  const url = safeUrl(node?.src)
  if (!url || !node.sgid || !node.fileName) return

  const { fileName, fileSize, contentType, caption } = node
  const preview = safeUrl(node.previewSrc)
  return {
    src: preview || url,
    blobUrl: representationToBlobUrl(url),
    fileName, fileSize, caption, contentType, sgid: node.sgid,
    hasPreview: Boolean(preview)
  }
}

export function openPreview(details) {
  const { dialog, box, close } = buildPreviewDialog({
    ...details,
    contentType: details.hasPreview && details.contentType === "application/pdf" ? "image/png" : details.contentType
  })
  document.body.appendChild(dialog)
  dialog.showModal()
  box.focus()
  document.body.classList.add("lexxy-preview-modal--open")
  return close
}
