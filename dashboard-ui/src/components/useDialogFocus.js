import { useEffect } from 'react'

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function resolveTarget(target) {
  if (typeof target === 'function') return target()
  return target?.current || target
}

function canFocus(element) {
  if (!element?.isConnected || element.disabled || element.hidden) return false
  if (element.closest('[hidden], [aria-hidden="true"]')) return false
  const style = window.getComputedStyle(element)
  return style.display !== 'none' && style.visibility !== 'hidden'
}

function focusIfAvailable(target) {
  const element = resolveTarget(target)
  if (!canFocus(element)) return false
  element.focus()
  return document.activeElement === element
}

export default function useDialogFocus({
  dialogRef,
  initialFocusRef,
  onClose,
  restoreFocusTarget,
  fallbackFocusTarget,
}) {
  useEffect(() => {
    const capturedOpener = document.activeElement
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab') return

      const dialog = dialogRef.current
      const focusable = dialog
        ? Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)).filter(canFocus)
        : []
      if (focusable.length === 0) {
        event.preventDefault()
        dialog?.focus()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const focusOutsideDialog = !dialog.contains(document.activeElement)
      if (event.shiftKey && (document.activeElement === first || focusOutsideDialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (document.activeElement === last || focusOutsideDialog)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    initialFocusRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      if (!focusIfAvailable(restoreFocusTarget || capturedOpener)) {
        focusIfAvailable(fallbackFocusTarget)
      }
    }
  }, [dialogRef, fallbackFocusTarget, initialFocusRef, onClose, restoreFocusTarget])
}
