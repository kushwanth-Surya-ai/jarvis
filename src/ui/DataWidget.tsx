import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore } from '../store'
import { BRIDGE_HTTP_URL } from '../config'
import * as sfx from '../lib/sfx'

/**
 * Centered, minimal sci-fi HUD widget for quantitative/pricing responses.
 * Shows only the requested figures alongside a real brand/topic logo,
 * with corner-bracket framing, segmented buffering bar, and motion + SFX.
 */
export function DataWidget({
  onSelectChip,
}: {
  onSelectChip?: (query: string) => void
} = {}) {
  const widget = useStore((s) => s.dataWidget)
  const setDataWidget = useStore((s) => s.setDataWidget)
  const [imgStage, setImgStage] = useState<'topic' | 'logo' | 'none'>('none')
  const [galleryIdx, setGalleryIdx] = useState<number | null>(null)
  const [slideshowOn, setSlideshowOn] = useState(false)
  const [maskNumbers, setMaskNumbers] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const runContactBridgeAction = async (payload: Record<string, unknown>) => {
    try {
      await fetch(`${BRIDGE_HTTP_URL}/contacts/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
    } catch {
      // ignore offline
    }
  }

  const copyContactField = async (key: string, value: string) => {
    try {
      await navigator.clipboard?.writeText(value)
    } catch {
      // fallback to bridge pbcopy
    }
    void runContactBridgeAction({ action: 'copy', text: value })
    setCopiedKey(key)
    setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800)
  }

  useEffect(() => {
    if (!widget) return
    setImgStage(
      widget.visualType === 'entity'
        ? widget.imageUrl
          ? 'topic'
          : widget.logoUrl
            ? 'logo'
            : 'none'
        : 'none',
    )
    if (widget.visualType === 'gallery' && widget.gallery) {
      setGalleryIdx(widget.gallery.selectedIndex ?? null)
      setSlideshowOn(Boolean(widget.gallery.slideshow))
    } else {
      setGalleryIdx(null)
      setSlideshowOn(false)
    }
    sfx.play('tool')
    const t = setTimeout(() => sfx.play('done'), 80)
    return () => clearTimeout(t)
  }, [widget])

  useEffect(() => {
    if (!slideshowOn || widget?.visualType !== 'gallery' || !widget.gallery?.items.length) return
    const len = widget.gallery.items.length
    const timer = setInterval(() => {
      setGalleryIdx((prev) => ((prev ?? -1) + 1) % len)
    }, 3500)
    return () => clearInterval(timer)
  }, [slideshowOn, widget])

  useEffect(() => {
    if (widget?.visualType !== 'gallery' || !widget.gallery?.items.length) return
    const len = widget.gallery.items.length
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'ArrowRight') {
        setGalleryIdx((prev) => ((prev ?? -1) + 1) % len)
      } else if (ev.key === 'ArrowLeft') {
        setGalleryIdx((prev) => ((prev ?? 0) - 1 + len) % len)
      } else if (ev.key === 'Escape') {
        if (slideshowOn || galleryIdx !== null) {
          setSlideshowOn(false)
          setGalleryIdx(null)
        } else {
          setDataWidget(null)
        }
      } else if (ev.key === 'Enter' && galleryIdx === null) {
        setGalleryIdx(0)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [widget, galleryIdx, slideshowOn, setDataWidget])

  const revealed = widget?.revealed !== false

  const activeImgSrc =
    imgStage === 'topic'
      ? widget?.imageUrl
      : imgStage === 'logo'
        ? widget?.logoUrl
        : undefined

  const handleImgError = () => {
    if (imgStage === 'topic' && widget?.logoUrl) setImgStage('logo')
    else setImgStage('none')
  }

  return (
    <AnimatePresence>
      {widget && (
        <motion.div
          key={widget.id}
          initial={{ opacity: 0, x: '-50%', y: '-44%', scale: 0.9, filter: 'blur(10px)' }}
          animate={{ opacity: 1, x: '-50%', y: '-50%', scale: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, x: '-50%', y: '-46%', scale: 0.94, filter: 'blur(8px)' }}
          transition={{ type: 'spring', stiffness: 280, damping: 24 }}
          style={{
            position: 'fixed',
            left: '50%',
            top: '46%',
            zIndex: 32,
            width:
              widget.visualType === 'clock' || widget.visualType === 'stat'
                ? 'min(360px, 86vw)'
                : widget.visualType === 'gallery'
                  ? 'min(940px, 94vw)'
                  : 'min(860px, 92vw)',
            background: 'rgba(4, 15, 28, 0.84)',
            backdropFilter: 'blur(20px) saturate(160%)',
            WebkitBackdropFilter: 'blur(20px) saturate(160%)',
            border: '1px solid rgba(34, 211, 238, 0.45)',
            boxShadow:
              '0 0 44px rgba(34, 211, 238, 0.2), 0 18px 50px rgba(0, 0, 0, 0.65), inset 0 0 24px rgba(34, 211, 238, 0.06)',
            padding: '20px 24px 22px',
            pointerEvents: 'auto',
          }}
        >
          {/* Corner brackets matching the sci-fi HUD reference */}
          <span style={{ position: 'absolute', top: -1, left: -1, width: 12, height: 12, borderTop: '2px solid #67e8f9', borderLeft: '2px solid #67e8f9' }} />
          <span style={{ position: 'absolute', top: -1, right: -1, width: 12, height: 12, borderTop: '2px solid #67e8f9', borderRight: '2px solid #67e8f9' }} />
          <span style={{ position: 'absolute', bottom: -1, left: -1, width: 12, height: 12, borderBottom: '2px solid #67e8f9', borderLeft: '2px solid #67e8f9' }} />
          <span style={{ position: 'absolute', bottom: -1, right: -1, width: 12, height: 12, borderBottom: '2px solid #67e8f9', borderRight: '2px solid #67e8f9' }} />

          {/* Top telemetry / buffering bar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              marginBottom: '14px',
              paddingBottom: '8px',
              borderBottom: '1px solid rgba(34, 211, 238, 0.18)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <span
                style={{
                  fontSize: '11px',
                  letterSpacing: '0.2em',
                  fontWeight: 700,
                  color: '#67e8f9',
                  textTransform: 'uppercase',
                }}
              >
                {widget.subject}
              </span>
              {widget.subtitle && (
                <span style={{ fontSize: '11px', color: 'rgba(207, 250, 254, 0.65)' }}>
                  · {widget.subtitle}
                </span>
              )}
              {/* Segmented buffering indicator */}
              <div style={{ display: 'flex', gap: '3px' }}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <motion.span
                    key={i}
                    initial={{ opacity: 0.2 }}
                    animate={{ opacity: [0.25, 1, 0.4] }}
                    transition={{ duration: 0.7, delay: i * 0.08, repeat: 1 }}
                    style={{
                      width: '8px',
                      height: '4px',
                      background: '#22d3ee',
                      borderRadius: '1px',
                    }}
                  />
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setDataWidget(null)}
              aria-label="Close widget"
              style={{
                background: 'transparent',
                border: '1px solid rgba(34, 211, 238, 0.28)',
                color: 'rgba(165, 243, 252, 0.8)',
                width: '22px',
                height: '22px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                fontSize: '12px',
                lineHeight: 1,
              }}
            >
              ×
            </button>
          </div>

          {/* Main row: Verified entity image (only if entity + score>=0.7) OR diagram OR text-only */}
          {widget.visualType === 'gallery' && widget.gallery ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {/* Source toggle + Filter chips + Slideshow */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {(['all', 'night', 'food', 'places', 'recent'] as const).map((f) => {
                    const active = widget.gallery!.activeFilter === f
                    return (
                      <button
                        key={f}
                        type="button"
                        onClick={() => onSelectChip?.(f === 'all' ? 'Clear filters' : `Filter ${f}`)}
                        style={{
                          padding: '4px 10px',
                          fontSize: '11px',
                          borderRadius: '999px',
                          textTransform: 'capitalize',
                          cursor: 'pointer',
                          border: active ? '1px solid #67e8f9' : '1px solid rgba(34, 211, 238, 0.3)',
                          background: active ? 'rgba(34, 211, 238, 0.22)' : 'rgba(34, 211, 238, 0.06)',
                          color: active ? '#ecfeff' : 'rgba(165, 243, 252, 0.85)',
                        }}
                      >
                        {f}
                      </button>
                    )
                  })}
                </div>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  {(['personal', 'web'] as const).map((src) => {
                    const active = widget.gallery!.source === src
                    return (
                      <button
                        key={src}
                        type="button"
                        onClick={() => onSelectChip?.(src === 'personal' ? 'Only my photos' : 'Show from web')}
                        style={{
                          padding: '4px 10px',
                          fontSize: '10px',
                          letterSpacing: '0.1em',
                          textTransform: 'uppercase',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          border: active ? '1px solid #67e8f9' : '1px solid rgba(34, 211, 238, 0.25)',
                          background: active ? 'rgba(34, 211, 238, 0.2)' : 'transparent',
                          color: active ? '#ecfeff' : 'rgba(165, 243, 252, 0.7)',
                        }}
                      >
                        {src === 'personal' ? 'My Photos' : 'Web'}
                      </button>
                    )
                  })}
                  {widget.gallery.items.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (slideshowOn) {
                          setSlideshowOn(false)
                        } else {
                          setGalleryIdx(galleryIdx ?? 0)
                          setSlideshowOn(true)
                        }
                      }}
                      style={{
                        padding: '4px 10px',
                        fontSize: '10px',
                        letterSpacing: '0.1em',
                        textTransform: 'uppercase',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        border: '1px solid rgba(34, 211, 238, 0.35)',
                        background: slideshowOn ? 'rgba(34, 211, 238, 0.24)' : 'rgba(34, 211, 238, 0.08)',
                        color: '#a5f3fc',
                      }}
                    >
                      {slideshowOn ? 'Stop' : 'Slideshow'}
                    </button>
                  )}
                </div>
              </div>

              {galleryIdx !== null && widget.gallery.items[galleryIdx] ? (
                /* Full-view lightbox inside HUD */
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div
                    style={{
                      position: 'relative',
                      width: '100%',
                      maxHeight: '340px',
                      display: 'flex',
                      justifyContent: 'center',
                      alignItems: 'center',
                      background: 'rgba(2, 10, 20, 0.7)',
                      border: '1px solid rgba(34, 211, 238, 0.3)',
                      borderRadius: '8px',
                      overflow: 'hidden',
                    }}
                  >
                    <img
                      src={widget.gallery.items[galleryIdx].url}
                      alt={widget.gallery.items[galleryIdx].title}
                      style={{ maxWidth: '100%', maxHeight: '330px', objectFit: 'contain' }}
                    />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '13px', fontWeight: 600, color: '#ecfeff' }}>
                        {widget.gallery.items[galleryIdx].title}
                      </div>
                      <div style={{ fontSize: '11px', color: 'rgba(165, 243, 252, 0.7)' }}>
                        {widget.gallery.items[galleryIdx].source}
                        {widget.gallery.items[galleryIdx].date ? ` · ${widget.gallery.items[galleryIdx].date}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => setGalleryIdx((galleryIdx - 1 + widget.gallery!.items.length) % widget.gallery!.items.length)}
                        style={{ padding: '4px 10px', fontSize: '11px', borderRadius: '4px', cursor: 'pointer', border: '1px solid rgba(34, 211, 238, 0.3)', background: 'rgba(34, 211, 238, 0.08)', color: '#a5f3fc' }}
                      >
                        Prev
                      </button>
                      <button
                        type="button"
                        onClick={() => setGalleryIdx((galleryIdx + 1) % widget.gallery!.items.length)}
                        style={{ padding: '4px 10px', fontSize: '11px', borderRadius: '4px', cursor: 'pointer', border: '1px solid rgba(34, 211, 238, 0.3)', background: 'rgba(34, 211, 238, 0.08)', color: '#a5f3fc' }}
                      >
                        Next
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectChip?.('Set this as wallpaper')}
                        style={{ padding: '4px 10px', fontSize: '11px', borderRadius: '4px', cursor: 'pointer', border: '1px solid rgba(34, 211, 238, 0.3)', background: 'rgba(34, 211, 238, 0.08)', color: '#a5f3fc' }}
                      >
                        Wallpaper
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectChip?.('Download this')}
                        style={{ padding: '4px 10px', fontSize: '11px', borderRadius: '4px', cursor: 'pointer', border: '1px solid rgba(34, 211, 238, 0.3)', background: 'rgba(34, 211, 238, 0.08)', color: '#a5f3fc' }}
                      >
                        Download
                      </button>
                      <button
                        type="button"
                        onClick={() => { setSlideshowOn(false); setGalleryIdx(null) }}
                        style={{ padding: '4px 10px', fontSize: '11px', borderRadius: '4px', cursor: 'pointer', border: '1px solid rgba(34, 211, 238, 0.4)', background: 'rgba(34, 211, 238, 0.16)', color: '#ecfeff' }}
                      >
                        Grid
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                /* Masonry / responsive grid (8-12 thumbnails) */
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                    gap: '10px',
                    maxHeight: '340px',
                    overflowY: 'auto',
                    paddingRight: '4px',
                  }}
                >
                  {widget.gallery.items.map((item, idx) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setGalleryIdx(idx)}
                      style={{
                        position: 'relative',
                        height: '124px',
                        padding: 0,
                        borderRadius: '8px',
                        overflow: 'hidden',
                        cursor: 'pointer',
                        border: '1px solid rgba(34, 211, 238, 0.28)',
                        background: 'rgba(8, 25, 44, 0.7)',
                        textAlign: 'left',
                      }}
                    >
                      <img
                        src={item.url}
                        alt={item.title}
                        loading="lazy"
                        decoding="async"
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                      <span
                        style={{
                          position: 'absolute',
                          left: 0,
                          right: 0,
                          bottom: 0,
                          padding: '4px 6px',
                          fontSize: '10px',
                          color: '#ecfeff',
                          background: 'linear-gradient(transparent, rgba(2, 8, 18, 0.88))',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {idx + 1}. {item.title}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {widget.summary && (
                <div style={{ fontSize: '12px', color: 'rgba(207, 250, 254, 0.8)' }}>
                  {widget.summary}
                </div>
              )}
            </div>
          ) : widget.visualType === 'contact' && widget.contact ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '14px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                  {widget.contact.photoUrl ? (
                    <img
                      src={widget.contact.photoUrl}
                      alt={widget.contact.fullName}
                      style={{
                        width: 60,
                        height: 60,
                        borderRadius: '50%',
                        objectFit: 'cover',
                        border: '1px solid rgba(34, 211, 238, 0.55)',
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 60,
                        height: 60,
                        borderRadius: '50%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: 'rgba(34, 211, 238, 0.14)',
                        border: '1px solid rgba(34, 211, 238, 0.45)',
                        color: '#67e8f9',
                        fontSize: '20px',
                        fontWeight: 700,
                      }}
                    >
                      {widget.contact.fullName
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((p) => p[0] ?? '')
                        .join('')
                        .toUpperCase()}
                    </div>
                  )}
                  <div>
                    <div style={{ fontSize: '22px', fontWeight: 700, color: '#ecfeff', lineHeight: 1.2 }}>
                      {widget.contact.fullName}
                    </div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px', flexWrap: 'wrap' }}>
                      {widget.contact.relationship && (
                        <span
                          style={{
                            fontSize: '11px',
                            padding: '2px 8px',
                            borderRadius: '999px',
                            background: 'rgba(34, 211, 238, 0.16)',
                            border: '1px solid rgba(34, 211, 238, 0.35)',
                            color: '#67e8f9',
                            textTransform: 'capitalize',
                          }}
                        >
                          {widget.contact.relationship}
                        </span>
                      )}
                      {widget.contact.organization && (
                        <span style={{ fontSize: '12px', color: 'rgba(165, 243, 252, 0.78)' }}>
                          {widget.contact.organization}
                          {widget.contact.jobTitle ? ` · ${widget.contact.jobTitle}` : ''}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMaskNumbers((v) => !v)}
                  style={{
                    padding: '4px 10px',
                    fontSize: '11px',
                    borderRadius: '999px',
                    cursor: 'pointer',
                    background: maskNumbers ? 'rgba(251, 191, 36, 0.18)' : 'rgba(8, 28, 48, 0.7)',
                    border: `1px solid ${maskNumbers ? 'rgba(251, 191, 36, 0.6)' : 'rgba(34, 211, 238, 0.28)'}`,
                    color: maskNumbers ? '#fde68a' : 'rgba(207, 250, 254, 0.85)',
                  }}
                >
                  {maskNumbers ? 'Unmask Numbers' : 'Screen-Share Mask'}
                </button>
              </div>

              {revealed && widget.contact.phones.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {widget.contact.phones.map((p, idx) => (
                    <div
                      key={`${p.label}-${idx}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        padding: idx === 0 ? '10px 14px' : '7px 12px',
                        background: idx === 0 ? 'rgba(34, 211, 238, 0.1)' : 'rgba(8, 28, 48, 0.55)',
                        border: `1px solid ${idx === 0 ? 'rgba(34, 211, 238, 0.4)' : 'rgba(34, 211, 238, 0.18)'}`,
                        borderRadius: '6px',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.1em', color: 'rgba(165, 243, 252, 0.7)' }}>
                          {p.label}
                        </div>
                        <div
                          style={{
                            fontSize: idx === 0 ? '22px' : '15px',
                            fontWeight: idx === 0 ? 700 : 500,
                            color: '#ecfeff',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {maskNumbers ? p.masked : p.value}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyContactField(`phone-${idx}`, p.value)}
                        style={{
                          padding: '5px 12px',
                          fontSize: '11px',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          background: 'rgba(34, 211, 238, 0.16)',
                          border: '1px solid rgba(34, 211, 238, 0.45)',
                          color: '#cffafe',
                        }}
                      >
                        {copiedKey === `phone-${idx}` ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {revealed && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px', fontSize: '12px' }}>
                  {widget.contact.emails.map((em, idx) => (
                    <div
                      key={`em-${idx}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        padding: '8px 10px',
                        background: 'rgba(8, 28, 48, 0.5)',
                        border: '1px solid rgba(34, 211, 238, 0.18)',
                        borderRadius: '6px',
                      }}
                    >
                      <div style={{ overflow: 'hidden' }}>
                        <div style={{ fontSize: '10px', textTransform: 'uppercase', color: 'rgba(165, 243, 252, 0.68)' }}>{em.label} email</div>
                        <div style={{ color: '#ecfeff', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>{em.value}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyContactField(`email-${idx}`, em.value)}
                        style={{
                          padding: '3px 8px',
                          fontSize: '10px',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          background: 'rgba(34, 211, 238, 0.12)',
                          border: '1px solid rgba(34, 211, 238, 0.3)',
                          color: '#cffafe',
                        }}
                      >
                        {copiedKey === `email-${idx}` ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  ))}

                  {widget.contact.birthday && (
                    <div
                      style={{
                        padding: '8px 10px',
                        background: 'rgba(8, 28, 48, 0.5)',
                        border: '1px solid rgba(34, 211, 238, 0.18)',
                        borderRadius: '6px',
                      }}
                    >
                      <div style={{ fontSize: '10px', textTransform: 'uppercase', color: 'rgba(165, 243, 252, 0.68)' }}>Birthday</div>
                      <div style={{ color: '#ecfeff' }}>
                        {widget.contact.birthday}
                        {typeof widget.contact.birthdayDaysUntil === 'number'
                          ? widget.contact.birthdayDaysUntil === 0
                            ? ' · Today!'
                            : ` · in ${widget.contact.birthdayDaysUntil} days`
                          : ''}
                      </div>
                    </div>
                  )}

                  {widget.contact.addresses.map((addr, idx) => (
                    <div
                      key={`addr-${idx}`}
                      style={{
                        padding: '8px 10px',
                        background: 'rgba(8, 28, 48, 0.5)',
                        border: '1px solid rgba(34, 211, 238, 0.18)',
                        borderRadius: '6px',
                      }}
                    >
                      <div style={{ fontSize: '10px', textTransform: 'uppercase', color: 'rgba(165, 243, 252, 0.68)' }}>{addr.label} address</div>
                      <a
                        href={addr.mapsUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: '#67e8f9', textDecoration: 'underline' }}
                      >
                        {addr.formatted}
                      </a>
                    </div>
                  ))}
                </div>
              )}

              {revealed && widget.contact.note && (
                <div
                  style={{
                    padding: '8px 12px',
                    background: 'rgba(8, 28, 48, 0.55)',
                    border: '1px solid rgba(34, 211, 238, 0.22)',
                    borderRadius: '6px',
                    fontSize: '12px',
                    color: 'rgba(207, 250, 254, 0.88)',
                  }}
                >
                  <span style={{ fontSize: '10px', textTransform: 'uppercase', color: 'rgba(165, 243, 252, 0.68)', marginRight: 8 }}>Notes:</span>
                  {widget.contact.note}
                </div>
              )}

              {revealed && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', paddingTop: '4px' }}>
                  {widget.contact.actions.callUrl && (
                    <button
                      type="button"
                      onClick={() => onSelectChip?.(`Call ${widget.contact!.fullName}`)}
                      style={{
                        padding: '6px 12px',
                        fontSize: '12px',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        background: 'rgba(34, 211, 238, 0.16)',
                        border: '1px solid rgba(34, 211, 238, 0.45)',
                        color: '#ecfeff',
                      }}
                    >
                      Call
                    </button>
                  )}
                  {widget.contact.actions.facetimeUrl && (
                    <button
                      type="button"
                      onClick={() => onSelectChip?.(`FaceTime ${widget.contact!.fullName}`)}
                      style={{
                        padding: '6px 12px',
                        fontSize: '12px',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        background: 'rgba(8, 28, 48, 0.7)',
                        border: '1px solid rgba(34, 211, 238, 0.35)',
                        color: '#cffafe',
                      }}
                    >
                      FaceTime
                    </button>
                  )}
                  {widget.contact.actions.messageUrl && (
                    <button
                      type="button"
                      onClick={() => onSelectChip?.(`Message ${widget.contact!.fullName}`)}
                      style={{
                        padding: '6px 12px',
                        fontSize: '12px',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        background: 'rgba(8, 28, 48, 0.7)',
                        border: '1px solid rgba(34, 211, 238, 0.35)',
                        color: '#cffafe',
                      }}
                    >
                      Message
                    </button>
                  )}
                  {widget.contact.actions.whatsappUrl && (
                    <button
                      type="button"
                      onClick={() => onSelectChip?.(`WhatsApp ${widget.contact!.fullName}`)}
                      style={{
                        padding: '6px 12px',
                        fontSize: '12px',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        background: 'rgba(16, 185, 129, 0.18)',
                        border: '1px solid rgba(52, 211, 153, 0.45)',
                        color: '#d1fae5',
                      }}
                    >
                      WhatsApp
                    </button>
                  )}
                  {widget.contact.actions.emailUrl && (
                    <button
                      type="button"
                      onClick={() => onSelectChip?.(`Email ${widget.contact!.fullName}`)}
                      style={{
                        padding: '6px 12px',
                        fontSize: '12px',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        background: 'rgba(8, 28, 48, 0.7)',
                        border: '1px solid rgba(34, 211, 238, 0.35)',
                        color: '#cffafe',
                      }}
                    >
                      Email
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void runContactBridgeAction({ action: 'openContacts', query: widget.contact!.fullName })}
                    style={{
                      padding: '6px 12px',
                      fontSize: '12px',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      background: 'rgba(8, 28, 48, 0.7)',
                      border: '1px solid rgba(34, 211, 238, 0.28)',
                      color: 'rgba(207, 250, 254, 0.85)',
                    }}
                  >
                    Open in Contacts
                  </button>
                </div>
              )}
            </div>
          ) : widget.visualType === 'contact_list' && widget.contactsList ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontSize: '15px', fontWeight: 600, color: '#ecfeff' }}>{widget.subject}</div>
              {widget.contactsList.map((c, idx) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onSelectChip?.(`select contact ${idx + 1}`)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    padding: '10px 14px',
                    background: 'rgba(8, 28, 48, 0.65)',
                    border: '1px solid rgba(34, 211, 238, 0.35)',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '14px', fontWeight: 600, color: '#ecfeff' }}>
                      {idx + 1}. {c.fullName}
                    </div>
                    <div style={{ fontSize: '11px', color: 'rgba(165, 243, 252, 0.72)' }}>
                      {[c.relationship, c.organization, c.emails[0]?.value].filter(Boolean).join(' · ') || 'macOS Contacts'}
                    </div>
                  </div>
                  <span style={{ fontSize: '12px', color: '#67e8f9' }}>Select →</span>
                </button>
              ))}
            </div>
          ) : widget.visualType === 'clock' || widget.visualType === 'stat' ? (
            <div style={{ textAlign: 'center', padding: '8px 0 4px' }}>
              <div
                style={{
                  fontSize: '10px',
                  letterSpacing: '0.16em',
                  textTransform: 'uppercase',
                  color: 'rgba(165, 243, 252, 0.72)',
                  marginBottom: '6px',
                }}
              >
                {widget.metrics[0]?.label}
              </div>
              <div
                style={{
                  fontSize: widget.metrics[0]?.value.length > 14 ? '22px' : '40px',
                  fontWeight: 700,
                  color: '#67e8f9',
                  letterSpacing: '-0.02em',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {widget.metrics[0]?.value}
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: '18px' }}>
            {widget.visualType === 'entity' && activeImgSrc && (
              <motion.div
                initial={{ opacity: 0, scale: 0.84 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: 0.06, type: 'spring', stiffness: 300, damping: 22 }}
                style={{
                  width: '112px',
                  height: '132px',
                  flexShrink: 0,
                  borderRadius: '8px',
                  border: '1px solid rgba(34, 211, 238, 0.45)',
                  background: 'rgba(8, 30, 50, 0.78)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                  position: 'relative',
                  boxShadow: 'inset 0 0 14px rgba(34, 211, 238, 0.14)',
                }}
              >
                <img
                  src={activeImgSrc}
                  alt={widget.subject}
                  decoding="async"
                  onError={handleImgError}
                  style={{
                    width: imgStage === 'topic' ? '100%' : '44px',
                    height: imgStage === 'topic' ? '100%' : '44px',
                    objectFit: imgStage === 'topic' ? 'cover' : 'contain',
                  }}
                />
              </motion.div>
            )}

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                flex: 1,
                minWidth: 0,
                opacity: revealed ? 1 : 0.45,
                transition: 'opacity 180ms ease',
              }}
            >
              {!revealed && (
                <div
                  style={{
                    fontSize: '11px',
                    letterSpacing: '0.16em',
                    color: 'rgba(103, 232, 249, 0.75)',
                    textTransform: 'uppercase',
                  }}
                >
                  Syncing answer…
                </div>
              )}
              {revealed && widget.visualType === 'diagram' && widget.diagramSteps && widget.diagramSteps.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                    padding: '12px 14px',
                    background: 'rgba(34, 211, 238, 0.06)',
                    border: '1px solid rgba(34, 211, 238, 0.3)',
                    borderRadius: '8px',
                  }}
                >
                  {widget.diagramSteps.map((step, i) => (
                    <div key={step} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span
                        style={{
                          fontSize: '12px',
                          fontWeight: 600,
                          color: '#67e8f9',
                          padding: '5px 10px',
                          borderRadius: '6px',
                          border: '1px solid rgba(34, 211, 238, 0.45)',
                          background: 'rgba(8, 30, 50, 0.8)',
                        }}
                      >
                        {step}
                      </span>
                      {i < widget.diagramSteps!.length - 1 && (
                        <span style={{ color: 'rgba(103, 232, 249, 0.7)', fontSize: '13px' }}>→</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {revealed && widget.highlight && (
                <div
                  style={{
                    padding: '10px 14px',
                    background: 'rgba(34, 211, 238, 0.12)',
                    border: '1px solid rgba(34, 211, 238, 0.45)',
                    borderRadius: '6px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '2px',
                  }}
                >
                  <span style={{ fontSize: '9px', letterSpacing: '0.16em', color: '#67e8f9', textTransform: 'uppercase' }}>
                    {widget.highlight.label}
                  </span>
                  <span style={{ fontSize: '18px', fontWeight: 700, color: '#ecfeff' }}>
                    {widget.highlight.value}
                  </span>
                </div>
              )}

              {revealed && (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '10px',
                }}
              >
                {widget.metrics.map((m, idx) => (
                  <motion.div
                    key={`${m.label}-${idx}`}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.1 + idx * 0.07, type: 'spring', stiffness: 320, damping: 24 }}
                    style={{
                      flex: '1 1 150px',
                      padding: '12px 16px',
                      background: 'rgba(34, 211, 238, 0.06)',
                      border: '1px solid rgba(34, 211, 238, 0.25)',
                      borderRadius: '6px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                      maxHeight: '280px',
                      overflowY: 'auto',
                    }}
                  >
                    <span
                      style={{
                        fontSize: '10px',
                        letterSpacing: '0.14em',
                        textTransform: 'uppercase',
                        color: 'rgba(165, 243, 252, 0.72)',
                      }}
                    >
                      {m.label}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '4px' }}>
                      <span
                        style={{
                          fontSize: m.value.length > 24 ? '16px' : '22px',
                          fontWeight: m.value.length > 24 ? 600 : 700,
                          lineHeight: m.value.length > 24 ? 1.4 : 1.2,
                          color: '#67e8f9',
                          letterSpacing: m.value.length > 24 ? '0.01em' : '-0.01em',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {m.value}
                      </span>
                      {m.unit && (
                        <span style={{ fontSize: '11px', color: 'rgba(207, 250, 254, 0.65)' }}>
                          {m.unit}
                        </span>
                      )}
                    </div>
                  </motion.div>
                ))}
              </div>

              )}
              {revealed && widget.summary && (
                <div
                  style={{
                    fontSize: '13px',
                    lineHeight: 1.45,
                    color: 'rgba(236, 254, 255, 0.85)',
                    maxHeight: '110px',
                    overflowY: 'auto',
                  }}
                >
                  {widget.summary}
                </div>
              )}

              {widget.sources && widget.sources.length > 0 && (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {widget.sources.map((src) => (
                    <span
                      key={src.name}
                      style={{
                        fontSize: '9px',
                        letterSpacing: '0.12em',
                        textTransform: 'uppercase',
                        padding: '2px 7px',
                        borderRadius: '4px',
                        border: '1px solid rgba(34, 211, 238, 0.25)',
                        color: 'rgba(165, 243, 252, 0.72)',
                      }}
                    >
                      {src.name}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
          )}

          {widget.clarifications && widget.clarifications.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '10px' }}>
              <span style={{ fontSize: '10px', letterSpacing: '0.1em', color: 'rgba(251, 191, 36, 0.85)', textTransform: 'uppercase' }}>
                Did you mean:
              </span>
              {widget.clarifications.map((c) => (
                <motion.button
                  key={c.label}
                  type="button"
                  whileHover={{ y: -1, opacity: 1 }}
                  whileTap={{ scale: 0.98 }}
                  onClick={() => onSelectChip?.(c.query)}
                  style={{
                    fontSize: '11px',
                    padding: '4px 10px',
                    borderRadius: '999px',
                    border: '1px solid rgba(251, 191, 36, 0.45)',
                    background: 'rgba(251, 191, 36, 0.1)',
                    color: '#fde68a',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  {c.label}
                </motion.button>
              ))}
            </div>
          )}

          {widget.followUps && widget.followUps.length > 0 && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '8px',
                marginTop: '14px',
                paddingTop: '12px',
                borderTop: '1px solid rgba(34, 211, 238, 0.16)',
              }}
            >
              {widget.followUps.map((q) => (
                <motion.button
                  key={q}
                  type="button"
                  onClick={() => onSelectChip?.(q)}
                  initial={{ opacity: 0.88 }}
                  whileHover={{ y: -1, opacity: 1 }}
                  whileTap={{ scale: 0.98 }}
                  transition={{ duration: 0.14 }}
                  style={{
                    background: 'rgba(34, 211, 238, 0.1)',
                    border: '1px solid rgba(34, 211, 238, 0.34)',
                    borderRadius: '999px',
                    padding: '5px 12px',
                    color: '#a5f3fc',
                    fontSize: '11px',
                    letterSpacing: '0.02em',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  {q}
                </motion.button>
              ))}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
