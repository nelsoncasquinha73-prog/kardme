'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { supabase } from '@/lib/supabaseClient'
import { LeadMagnet, FormField } from '@/lib/crm/leadMagnets'
import { visibleLeadMagnetSuccessText } from '@/lib/crm/leadMagnetSuccess'
import styles from './form.module.css'

export default function FormPage() {
  const params = useParams()
  const slug = Array.isArray((params as any).slug) ? (params as any).slug[0] : (params as any).slug
  const [magnet, setMagnet] = useState<(LeadMagnet & { confirmation_required?: boolean }) | null>(null)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [downloadLabel, setDownloadLabel] = useState('')
  const [confirmationMessage, setConfirmationMessage] = useState('')
  const [formData, setFormData] = useState<Record<string, any>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [consent, setConsent] = useState(false)

  useEffect(() => {
    loadMagnet()
  }, [slug])

  async function loadMagnet() {
    setLoading(true)
    try {
      const response = await fetch(`/api/lead-magnets/get/${encodeURIComponent(slug)}`)
      if (response.status === 404) {
        setLoading(false)
        return
      }
      if (!response.ok) throw new Error('Erro ao carregar formulário')
      const data = await response.json()
      if (data) {
        // form_fields vem diretamente do lead_magnets
        const formFields = Array.isArray(data.form_fields) ? data.form_fields : []
        const formWithFields = {
          ...data,
          form_fields: formFields
        }
        setMagnet(formWithFields)
        // Incrementar views_count via RPC
        await supabase.rpc('increment_lead_magnet_views', { magnet_id: data.id })
      }
    } catch (e) {
      console.error(e)
    }
    setLoading(false)
  }

  function shouldShowField(field: FormField): boolean {
    if (!field.showIf) return true

    const dependsOnValue = formData[field.showIf.fieldId]
    if (!dependsOnValue) return false

    if (Array.isArray(dependsOnValue)) {
      return dependsOnValue.includes(field.showIf.value)
    }

    return dependsOnValue === field.showIf.value
  }

  function validateField(field: FormField, value: any): string | null {
    if (field.required && (!value || (Array.isArray(value) && value.length === 0))) {
      return `${field.label} é obrigatório`
    }

    if (field.type === 'email' && value) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      if (!emailRegex.test(value)) {
        return `${field.label} deve ser um email válido`
      }
    }

    if (field.type === 'tel' && value) {
      const telRegex = /^[\d\s\-\+$$]+$/
      if (!telRegex.test(value)) {
        return `${field.label} deve ser um telefone válido`
      }
    }

    return null
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()

    const newErrors: Record<string, string> = {}
    const visibleFields = (magnet?.form_fields || []).filter(shouldShowField)

    visibleFields.forEach((field) => {
      const error = validateField(field, formData[field.id])
      if (error) newErrors[field.id] = error
    })

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors)
      return
    }

    if (!magnet?.confirmation_required && !consent) {
      alert('Tens de autorizar para podermos entrar em contacto contigo.')
      return
    }

    setSubmitting(true)
    try {
      const formDataSummary = visibleFields
        .map((field) => {
          const value = formData[field.id]
          const displayValue = Array.isArray(value) ? value.join(', ') : value
          return `${field.label}: ${displayValue}`
        })
        .join('\n')

      const res = await fetch('/api/lead-magnets/submit-form', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: magnet!.slug,
          formData,
          marketing_opt_in: consent,
        }),
      })

      const json = await res.json()
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao enviar formulário')
      }


      setConfirmationMessage(json.confirmation_message || '')
      setDownloadLabel(json.immediate_download ? json.download_button_text : '')
      setSubmitted(true)
    } catch (e: any) {
      alert('Erro ao enviar: ' + e.message)
    }
    setSubmitting(false)
  }

  function handleFieldChange(fieldId: string, value: any) {
    setFormData((prev) => ({ ...prev, [fieldId]: value }))
    setErrors((prev) => {
      const next = { ...prev }
      delete next[fieldId]
      return next
    })
  }

  if (loading) {
    return (
      <div className={styles.container}>
        <div className={styles.card}>
          <p style={{ color: 'rgba(255,255,255,0.5)' }}>A carregar...</p>
        </div>
      </div>
    )
  }

  if (!magnet) {
    return (
      <div className={styles.container}>
        <div className={styles.card}>
          <h1>Lead Magnet não encontrado</h1>
        </div>
      </div>
    )
  }

  if (submitted) {
    const successMessage = visibleLeadMagnetSuccessText(magnet)
    return (
      <div className={styles.container}>
        <div className={styles.card} style={{ position: 'relative' }}>
          <button
            onClick={() => {
              setSubmitted(false)
              setFormData({})
              setErrors({})
              setConsent(false)
            }}
            style={{
              position: 'absolute',
              top: '15px',
              right: '15px',
              background: 'transparent',
              border: 'none',
              color: 'rgba(255,255,255,0.6)',
              fontSize: '28px',
              cursor: 'pointer',
              padding: '0',
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'color 0.2s',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.color = 'rgba(255,255,255,1)')}
            onMouseLeave={(e) => (e.currentTarget.style.color = 'rgba(255,255,255,0.6)')}
            aria-label="Fechar"
          >
            ✕
          </button>
          <h1>✅ Obrigado!</h1>
          {confirmationMessage && <p>{confirmationMessage}</p>}
          {successMessage && <p style={{ whiteSpace: 'pre-wrap' }}>{successMessage}</p>}
          {downloadLabel && <a className={styles.submitButton} href={`/api/lm/download/${encodeURIComponent(slug)}`}>{downloadLabel}</a>}
        </div>
      </div>
    )
  }

  const visibleFields = (magnet.form_fields || []).filter(shouldShowField)

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        {(magnet.capture_page_image || magnet.cover_image_url) && (
          <img
            src={(magnet.capture_page_image || magnet.cover_image_url) as any}
            alt={magnet.title}
            className={styles.coverImage}
          />
        )}

        <h1>{magnet.capture_page_title || magnet.title}</h1>
        {(magnet.capture_page_subtitle || magnet.description) && (
          <p className={styles.description}>{magnet.capture_page_subtitle || magnet.description}</p>
        )}

        <form onSubmit={handleSubmit} className={styles.form}>
          {visibleFields.map((field) => (
            <div key={field.id} className={styles.formGroup}>
              <label htmlFor={field.id} className={styles.label}>
                {field.label}
                {field.required && <span className={styles.required}>*</span>}
              </label>

              {field.type === 'textarea' && (
                <textarea
                  id={field.id}
                  value={formData[field.id] || ''}
                  onChange={(e) => handleFieldChange(field.id, e.target.value)}
                  placeholder={field.placeholder}
                  className={styles.textarea}
                />
              )}

              {['text', 'email', 'tel'].includes(field.type) && (
                <input
                  id={field.id}
                  type={field.type}
                  value={formData[field.id] || ''}
                  onChange={(e) => handleFieldChange(field.id, e.target.value)}
                  placeholder={field.placeholder}
                  className={styles.input}
                />
              )}

              {field.type === 'select' && (
                <select
                  id={field.id}
                  value={formData[field.id] || ''}
                  onChange={(e) => handleFieldChange(field.id, e.target.value)}
                  className={styles.select}
                >
                  <option value="">Seleciona uma opção</option>
                  {(field.options || []).map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              )}

              {field.type === 'radio' && (
                <div className={styles.radioGroup}>
                  {(field.options || []).map((option) => (
                    <label key={option} className={styles.radioLabel}>
                      <input
                        type="radio"
                        name={field.id}
                        value={option}
                        checked={formData[field.id] === option}
                        onChange={(e) => handleFieldChange(field.id, e.target.value)}
                      />
                      {option}
                    </label>
                  ))}
                </div>
              )}

              {field.type === 'checkbox' && (
                <div className={styles.checkboxGroup}>
                  {(field.options || []).map((option) => (
                    <label key={option} className={styles.checkboxLabel}>
                      <input
                        type="checkbox"
                        value={option}
                        checked={(formData[field.id] || []).includes(option)}
                        onChange={(e) => {
                          const current = formData[field.id] || []
                          const updated = e.target.checked
                            ? [...current, option]
                            : current.filter((v: string) => v !== option)
                          handleFieldChange(field.id, updated)
                        }}
                      />
                      {option}
                    </label>
                  ))}
                </div>
              )}

              {errors[field.id] && <p className={styles.error}>{errors[field.id]}</p>}
            </div>
          ))}

          <div className={styles.formGroup} style={{ marginTop: 10 }}>
            <label className={styles.checkboxLabel}>
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              {magnet.confirmation_required
                ? 'Aceito receber comunicações de marketing por email.'
                : 'Autorizo o contacto para dar seguimento ao meu pedido e comunicação de novidades.'}
            </label>
          </div>

          <button type="submit" disabled={submitting} className={styles.submitButton}>
            {submitting ? 'A enviar...' : 'Enviar'}
          </button>
        </form>
      </div>
    </div>
  )
}
