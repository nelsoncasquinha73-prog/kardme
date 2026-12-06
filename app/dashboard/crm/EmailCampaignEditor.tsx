'use client'
import ImageUploadInput from './ImageUploadInput'
import VideoUploadInput from './VideoUploadInput'

import { generateEmailHtmlBody } from './emailBlockRenderer'
import { createEmailTemplate, updateEmailTemplate } from '@/lib/crm/emailTemplates'
import { parseVideoLink, getVimeoThumbnail } from '@/lib/crm/videoLinkParser'
import { generateThumbnailFromVideoUrl } from '@/lib/crm/videoThumbnailFromUrl'
import EmailTextBlockEditor from './EmailTextBlockEditor'
import type { KardmeAudience } from '@/lib/crm/kardmeNews'
import { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabaseClient'
import { useToast } from '@/lib/toast-context'
import {
  createBroadcast,
  updateBroadcast,
  sendBroadcast,
} from '@/lib/crm/emailMarketing'
import { DEFAULT_EMAIL_BLOCKS, type EmailBlockType } from '@/lib/crm/emailEditor'
import { fetchLeadTypes, type LeadType } from '@/lib/crm/leadTypes'
import EmailPreviewModal from './EmailPreviewModal'
import TextBlockEditor from './TextBlockEditor'
import { FiX, FiPlus, FiTrash2, FiEye } from 'react-icons/fi'

export type EmailBlock = {
  id: string
  type: EmailBlockType
  content: Record<string, any>
}

interface EmailCampaignEditorProps {
  userId: string
  broadcastId?: string
  templateId?: string
  sourceTemplateId?: string
  preSelectedLeadIds?: string[]
  onClose: () => void
  onSave: () => void
  isBulkMode?: boolean
  bulkLeadIds?: string[]
  bulkEmailCardId?: string
  bulkSendTiming?: 'now' | 'scheduled'
  bulkScheduledAt?: string
  onSendBulkEmail?: (cardId: string, timing: 'now' | 'scheduled', scheduledAt?: string) => Promise<void>
}

export default function EmailCampaignEditor({ userId, broadcastId: initialBroadcastId, templateId, sourceTemplateId, preSelectedLeadIds, onClose, onSave, isBulkMode, bulkLeadIds: initialBulkLeadIds, bulkEmailCardId: initialBulkEmailCardId, bulkSendTiming: initialBulkSendTiming, bulkScheduledAt: initialBulkScheduledAt, onSendBulkEmail }: EmailCampaignEditorProps) {
  const { addToast } = useToast()

  // Buscar contexto do cartão principal do utilizador para a IA
  useEffect(() => {
    const loadCardContext = async () => {
      const { data } = await supabase
        .from('cards')
        .select('title, business_category, business_subcategory, description')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .single()
      if (data) setCardContext(data)
    }
    loadCardContext()
  }, [userId])
  const [title, setTitle] = useState('')
  const [templateCategory, setTemplateCategory] = useState('Geral')
  const [subject, setSubject] = useState('')
  const [preheader, setPreheader] = useState('')
  const [notifyOnVideoOpens, setNotifyOnVideoOpens] = useState(false)
  const [currentBroadcastId, setCurrentBroadcastId] = useState<string | undefined>(initialBroadcastId)
  const [blocks, setBlocks] = useState<EmailBlock[]>([])
  const [audiences, setAudiences] = useState<LeadType[]>([])
  const [selectedAudiences, setSelectedAudiences] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [showAIModal, setShowAIModal] = useState(false)
  const [aiPrompt, setAIPrompt] = useState('')
  const [businessContext, setBusinessContext] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('kardme_business_context') || ''
    return ''
  })
  const [cardContext, setCardContext] = useState<{ business_category?: string; business_subcategory?: string; description?: string; title?: string } | null>(null)
  const [aiGenerating, setAIGenerating] = useState(false)
  const [aiError, setAIError] = useState<string | null>(null)
  const [showPreviewModal, setShowPreviewModal] = useState(false)
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null)
  const [canSelectKardmeAudience, setCanSelectKardmeAudience] = useState(false)
  const [kardmeAudience, setKardmeAudience] = useState<KardmeAudience>('crm')
  const [kardmeNewsConfirmed, setKardmeNewsConfirmed] = useState(false)
  const includePlatform = canSelectKardmeAudience && kardmeAudience !== 'crm'
  const includeCrm = !canSelectKardmeAudience || kardmeAudience !== 'platform'
  const [showSendModal, setShowSendModal] = useState(false)
  const [sendingTest, setSendingTest] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendingTo, setSendingTo] = useState<'audience' | 'all' | 'individual' | 'manual'>(preSelectedLeadIds && preSelectedLeadIds.length === 1 ? 'individual' : preSelectedLeadIds && preSelectedLeadIds.length > 1 ? 'all' : 'audience')
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(preSelectedLeadIds?.length === 1 ? preSelectedLeadIds[0] : null)
  const [manualEmail, setManualEmail] = useState<string>('')
  const [bulkLeadIds, setBulkLeadIds] = useState<string[]>(initialBulkLeadIds || [])
  const [bulkEmailCardId, setBulkEmailCardId] = useState<string>(initialBulkEmailCardId || '')
  const [senderCards, setSenderCards] = useState<any[]>([])
  const [loadingSenderCards, setLoadingSenderCards] = useState(false)
  const [bulkSendTiming, setBulkSendTiming] = useState<'now' | 'scheduled'>(initialBulkSendTiming || 'now')
  const [bulkScheduledAt, setBulkScheduledAt] = useState<string>(initialBulkScheduledAt || '')
  const [showBulkLeadSelector, setShowBulkLeadSelector] = useState(false)
  const [bulkLeadSearch, setBulkLeadSearch] = useState('')
  const [leads, setLeads] = useState<any[]>([])


  useEffect(() => {
    loadData()
  }, [userId, initialBroadcastId, templateId, sourceTemplateId])

  // Load cards to select sender
  useEffect(() => {
    const loadSenderCards = async () => {
      setLoadingSenderCards(true)
      try {
        const { data, error } = await supabase
          .from('cards')
          .select('id, name, title, slug, created_at')
          .eq('user_id', userId)
          .order('created_at', { ascending: false })

        if (error) throw error
        const list = (data || []) as any[]
        setSenderCards(list)

        // O remetente deve ser escolhido explicitamente pelo utilizador.
        // Nunca selecionar automaticamente o cartão mais recente.
      } catch (e) {
        console.error(e)
        setSenderCards([])
      }
      setLoadingSenderCards(false)
    }

    loadSenderCards()
  }, [userId])

  // Regenerar preview quando blocks mudam
  useEffect(() => {
    const timer = setTimeout(() => {
      // Força re-render do preview (se existir componente de preview)
      // Por agora, isto é só para garantir que o estado está sincronizado
    }, 300)
    return () => clearTimeout(timer)
  }, [blocks])

  async function loadData() {
    setLoading(true)
    try {
      const auds = await fetchLeadTypes(userId)
      const { data: leadsData, error: leadsError } = await supabase.from('leads').select('id, name, email, audience_ids, marketing_opt_in').eq('user_id', userId)
      setLeads(leadsError ? [] : (leadsData || []))
      setAudiences(auds)

      if (templateId || (sourceTemplateId && !currentBroadcastId)) {
        const { data, error } = await supabase
          .from('email_templates')
          .select('id, name, category, subject, blocks')
          .eq('id', templateId || sourceTemplateId)
          .eq('user_id', userId)
          .single()

        if (error) throw error
        if (!data?.blocks || !Array.isArray(data.blocks)) {
          throw new Error('Template visual sem blocos válidos')
        }

        setTitle(data.name)
        setTemplateCategory(data.category || 'Geral')
        setSubject(data.subject)
        setBlocks(data.blocks as EmailBlock[])
      } else if (currentBroadcastId) {
        const { data, error } = await supabase
          .from('email_broadcasts')
          .select('*')
          .eq('id', currentBroadcastId)
          .eq('user_id', userId)
          .single()

        if (error) throw error
        if (data) {
          setTitle(data.title)
          setSubject(data.subject)
          setPreheader(data.preheader || '')
          setNotifyOnVideoOpens(data.notify_on_video_opens || false)
          setBulkEmailCardId(data.sender_card_id || '')
          setBlocks(data.html_content?.blocks || [])
        }
      }
    } catch (e) {
      console.error(e)
      addToast('Erro ao carregar dados', 'error')
    }
    setLoading(false)
  }

  function addBlock(blockType: EmailBlockType) {
    const template = DEFAULT_EMAIL_BLOCKS.find((b) => b.block_type === blockType)
    if (!template) return

    const newBlock: EmailBlock = {
      id: Date.now().toString(),
      type: blockType,
      content: { ...template.content },
    }

    setBlocks([...blocks, newBlock])
    setSelectedBlockId(newBlock.id)
  }

  function removeBlock(blockId: string) {
    setBlocks(blocks.filter((b) => b.id !== blockId))
    if (selectedBlockId === blockId) setSelectedBlockId(null)
  }

  function updateBlock(blockId: string, updates: Record<string, any>) {
    setBlocks(
      blocks.map((b) =>
        b.id === blockId
          ? {
              ...b,
              content: { ...b.content, ...updates },
            }
          : b
      )
    )
  }

  function moveBlock(blockId: string, direction: 'up' | 'down') {
    const index = blocks.findIndex((b) => b.id === blockId)
    if (index === -1) return
    if (direction === 'up' && index === 0) return
    if (direction === 'down' && index === blocks.length - 1) return

    const newBlocks = [...blocks]
    const swapIndex = direction === 'up' ? index - 1 : index + 1
    ;[newBlocks[index], newBlocks[swapIndex]] = [newBlocks[swapIndex], newBlocks[index]]
    setBlocks(newBlocks)
  }

  async function handleSendTest() {
    if (sendingTest || sending) return

    if (!subject.trim() || blocks.length === 0) {
      addToast('Preenche o assunto e adiciona pelo menos um bloco', 'error')
      return
    }

    if (!bulkEmailCardId || !senderCards.some((c: any) => c.id === bulkEmailCardId)) {
      addToast('Seleciona primeiro o cartão remetente', 'error')
      return
    }

    setSendingTest(true)

    try {
      const { data, error } = await supabase.auth.getSession()
      const token = data.session?.access_token

      if (error || !token) {
        throw new Error('Sessão expirada. Inicia sessão novamente.')
      }

      const htmlBody = generateEmailHtmlBody(
        blocks,
        subject,
        preheader,
        currentBroadcastId || undefined
      )

      const response = await fetch('/api/crm/email/send-test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          subject: subject.trim(),
          htmlBody,
          senderCardId: bulkEmailCardId,
        }),
      })

      const result = await response.json()

      if (!response.ok) {
        throw new Error(result?.error || 'Não foi possível enviar o teste')
      }

      addToast(`Teste enviado para ${result.sentTo}`, 'success')
    } catch (error: any) {
      addToast(error?.message || 'Erro ao enviar teste', 'error')
    } finally {
      setSendingTest(false)
    }
  }

  useEffect(() => {
    if (!showSendModal) return
    let active = true
    async function checkAccess() {
      const { data } = await supabase.auth.getSession()
      if (!data.session || data.session.user.id !== userId) return
      const response = await fetch('/api/crm/email/kardme-audience', {
        headers: { Authorization: `Bearer ${data.session.access_token}` },
        cache: 'no-store',
      })
      if (active) setCanSelectKardmeAudience(response.ok)
    }
    void checkAccess().catch(() => { if (active) setCanSelectKardmeAudience(false) })
    return () => { active = false }
  }, [showSendModal, userId])

  async function handleSend() {
    if (!title.trim() || !subject.trim()) {
      addToast('Preenche título e assunto', 'error')
      return
    }

    if (blocks.length === 0) {
      addToast('Adiciona pelo menos um bloco', 'error')
      return
    }

    if (!bulkEmailCardId || !senderCards.some((c: any) => c.id === bulkEmailCardId)) {
      addToast('Confirma primeiro o cartão remetente', 'error')
      return
    }

    if (includePlatform && !kardmeNewsConfirmed) return

    setSending(true)
    try {
      let recipients: Array<{ email: string; leadId?: string; name?: string | null }> = []

      if (sendingTo === 'audience' && selectedAudiences.size > 0) {
        const audIds = Array.from(selectedAudiences)
        recipients = leads
          .filter((l: any) => {
            const lAuds: string[] = l.audience_ids || []
            return audIds.some(aid => lAuds.includes(aid))
          })
          .map((l: any) => ({ email: l.email, leadId: l.id, name: l.name || null }))
          .filter((r) => r.email)
      } else if (sendingTo === 'all') {
        const pool = preSelectedLeadIds && preSelectedLeadIds.length > 1
          ? leads.filter((l: any) => preSelectedLeadIds.includes(l.id))
          : leads
        recipients = pool.map((l: any) => ({ email: l.email, leadId: l.id, name: l.name || null }))
      } else if (sendingTo === 'individual' && selectedLeadId) {
        const lead = leads.find((l: any) => l.id === selectedLeadId)
        if (lead?.email) {
          recipients = [{ email: lead.email, leadId: lead.id, name: lead.name || null }]
        }
      } else if (sendingTo === 'manual' && manualEmail.trim()) {
        recipients = [{ email: manualEmail.trim() }]
      }

      // Excluir leads sem autorização de marketing.
      // O servidor volta a validar o consentimento antes do envio.
      const authorizedEmails = new Set(
        leads
          .filter((l: any) => l.marketing_opt_in === true && l.email)
          .map((l: any) => String(l.email).trim().toLowerCase())
      )

      recipients = includeCrm ? recipients.filter(r =>
        typeof r.email === 'string' && authorizedEmails.has(r.email.trim().toLowerCase())
      ) : []

      if (recipients.length === 0 && includeCrm) {
        addToast('Sem destinatários autorizados para marketing', 'error')
        setSending(false)
        return
      }

      let bcastId = currentBroadcastId
      if (!currentBroadcastId) {
        const htmlContent = { blocks, createdAt: new Date().toISOString() }
        const { data, error } = await supabase
          .from('email_broadcasts')
          .insert({
            user_id: userId,
            title,
            subject,
            preheader,
            sender_card_id: bulkEmailCardId || null,
            html_content: htmlContent,
          })
          .select()
          .single()

        if (error) throw error
        bcastId = data.id
      }

      // Auto-save: se já existe broadcast, atualiza antes de enviar
      if (currentBroadcastId) {
        const htmlContent = { blocks, createdAt: new Date().toISOString() }
        await updateBroadcast(currentBroadcastId, userId, {
          title,
          subject,
          preheader,
          sender_card_id: bulkEmailCardId || null,
          html_content: htmlContent,
          notify_on_video_opens: notifyOnVideoOpens,
        })
        bcastId = currentBroadcastId
      }

      if (!bcastId) {
        throw new Error('Broadcast inválido')
      }

      // Render blocks to HTML for email
      const htmlBody = generateEmailHtmlBody(blocks, subject, preheader, bcastId)
      
      const result: { sent: number; failed: number } = await sendBroadcast(
        userId, bcastId, recipients, subject, htmlBody,
        undefined, undefined, canSelectKardmeAudience ? kardmeAudience : undefined,
        includePlatform ? kardmeNewsConfirmed : undefined
      )
      addToast(`✅ ${result.sent} emails enviados!`, 'success')
      setShowSendModal(false)
      setSelectedLeadId(null)
      setManualEmail('')
      setSendingTo('audience')
      onSave()
      onClose()
    } catch (e: any) {
      console.error(e)
      addToast(e.message || 'Erro ao enviar', 'error')
    }
    setSending(false)
  }

  async function handleSave() {
    if (templateId) {
      if (!title.trim() || !subject.trim() || blocks.length === 0) {
        addToast('Preenche o nome, o assunto e o conteúdo do template', 'error')
        return
      }

      setSaving(true)
      try {
        const { error } = await updateEmailTemplate({
          templateId,
          name: title.trim(),
          category: templateCategory,
          subject: subject.trim(),
          body: generateEmailHtmlBody(blocks, subject, preheader),
          blocks,
        })

        if (error) throw error

        addToast('Template atualizado com sucesso!', 'success')
        onSave()
      } catch (e: any) {
        console.error('[UPDATE_EMAIL_TEMPLATE]', e)
        addToast(e?.message || 'Erro ao atualizar template', 'error')
      } finally {
        setSaving(false)
      }
      return
    }

    if (!title.trim() || !subject.trim()) {
      addToast('Preenche título e assunto', 'error')
      return
    }

    if (blocks.length === 0) {
      addToast('Adiciona pelo menos um bloco', 'error')
      return
    }

    setSaving(true)
    try {
      const htmlContent = {
        blocks,
        createdAt: new Date().toISOString(),
      }

      if (currentBroadcastId) {
        await updateBroadcast(currentBroadcastId!, userId, {
          title,
          subject,
          preheader,
          sender_card_id: bulkEmailCardId || null,
          html_content: htmlContent,
          notify_on_video_opens: notifyOnVideoOpens,
        })
        addToast('Campanha atualizada!', 'success')
      } else {
        const newBroadcast = await createBroadcast(userId, {
          title,
          subject,
          preheader,
          sender_card_id: bulkEmailCardId || null,
          html_content: htmlContent,
          notify_on_video_opens: notifyOnVideoOpens,
        })
        if (newBroadcast?.id) setCurrentBroadcastId(newBroadcast.id)
        addToast('Campanha criada!', 'success')
      }

      onSave()
    } catch (e) {
      console.error(e)
      addToast('Erro ao guardar campanha', 'error')
    }
    setSaving(false)
  }

  if (loading) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: 'rgba(255,255,255,0.5)' }}>
        A carregar...
      </div>
    )
  }

  const selectedBlock = blocks.find((b) => b.id === selectedBlockId)

  return (
    <>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '180px 1fr 320px',
          gap: 0,
          height: '100vh',
          background: '#0f172a',
        }}
      >
        {/* COLUNA ESQUERDA: BLOCOS */}
        <div
          style={{
            borderRight: '1px solid rgba(255,255,255,0.1)',
            padding: '16px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <h3 style={{ color: '#fff', fontWeight: 800, margin: 0, fontSize: 13 }}>Blocos</h3>
          {DEFAULT_EMAIL_BLOCKS.map((template, idx) => (
            <button
              key={`${template.block_type}-${idx}`}
              onClick={() => addBlock(template.block_type)}
              style={{
                padding: '10px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.05)',
                color: '#fff',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
                transition: 'all 0.2s',
              }}
              onMouseEnter={(e) => {
                ;(e.currentTarget as HTMLButtonElement).style.background = 'rgba(255,255,255,0.1)'
              }}
              onMouseLeave={(e) => {
                ;(e.currentTarget as HTMLButtonElement).style.background = 'rgba(255,255,255,0.05)'
              }}
            >
              + {template.name}
            </button>
          ))}
        </div>

        {/* COLUNA CENTRAL: CANVAS + HEADER */}
        <div style={{ display: 'flex', flexDirection: 'column', overflow: 'auto', flex: 1, minHeight: 0 }}>
          {/* Header */}
          <div
            style={{
              padding: '16px 20px',
              borderBottom: '1px solid rgba(255,255,255,0.1)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              <h2 style={{ color: '#fff', fontWeight: 900, margin: '0 0 4px', fontSize: 18 }}>
                Editor de Email
              </h2>
              <p style={{ color: 'rgba(255,255,255,0.5)', margin: 0, fontSize: 12 }}>
                {title || 'Sem título'}
              </p>
            </div>
            <button
              onClick={onClose}
              style={{
                background: 'rgba(255,255,255,0.08)',
                border: '1px solid rgba(255,255,255,0.15)',
                borderRadius: 8,
                color: '#fff',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 700,
                padding: '6px 14px',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <FiX size={14} /> Fechar
            </button>

          </div>

          {/* Metadata */}
          <div
            style={{
              padding: '12px 20px',
              borderBottom: '1px solid rgba(255,255,255,0.1)',
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 12,
            }}
          >
            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 11,
                  color: 'rgba(255,255,255,0.6)',
                  marginBottom: 4,
                  fontWeight: 700,
                }}
              >
                Título
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Nome da campanha"
                style={{
                  width: '100%',
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid rgba(255,255,255,0.15)',
                  background: 'rgba(255,255,255,0.08)',
                  color: '#fff',
                  fontSize: 12,
                }}
              />
            </div>
            <div>
              <label
                style={{
                  display: 'block',
                  fontSize: 11,
                  color: 'rgba(255,255,255,0.6)',
                  marginBottom: 4,
                  fontWeight: 700,
                }}
              >
                Assunto
              </label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Assunto do email"
                style={{
                  width: '100%',
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid rgba(255,255,255,0.15)',
                  background: 'rgba(255,255,255,0.08)',
                  color: '#fff',
                  fontSize: 12,
                }}
              />
              {/* Variáveis disponíveis */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', marginRight: 4, lineHeight: '22px' }}>Variáveis:</span>
                {[
                  { label: '👤 Nome', value: '{nome}' },
                  { label: '📧 Email', value: '{email}' },
                ].map((v) => (
                  <button
                    key={v.value}
                    type="button"
                    onClick={() => {
                      const insertFn = (window as any).__kardmeInsertVar
                      if (insertFn) {
                        insertFn(v.value)
                      } else {
                        navigator.clipboard.writeText(v.value)
                        addToast(`${v.value} copiado! Cola no bloco de texto.`, 'success')
                      }
                    }}
                    title={`Inserir ${v.value} no cursor`}
                    style={{
                      padding: '2px 8px',
                      borderRadius: 20,
                      border: '1px solid rgba(139,92,246,0.4)',
                      background: 'rgba(139,92,246,0.1)',
                      color: '#a78bfa',
                      fontSize: 11,
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
              {/* Notificar por email quando alguém abrir vídeo */}
              <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={notifyOnVideoOpens}
                    onChange={(e) => setNotifyOnVideoOpens(e.target.checked)}
                    style={{ cursor: 'pointer' }}
                  />
                  <span style={{ fontSize: 13, color: '#fff' }}>Notificar por email quando alguém abrir o vídeo</span>
                </label>
              </div>
            </div>
          </div>

          {/* Canvas */}
          <div
            style={{
              flex: 1,
              overflow: 'auto',
              padding: '20px',
              display: 'flex',
              justifyContent: 'center',
              background: 'rgba(255,255,255,0.02)',
            }}
          >
            <div
              style={{
                width: 600,
                background: '#fff',
                borderRadius: 12,
                boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
                overflow: 'auto',
              }}
            >
              {blocks.length === 0 ? (
                <div style={{ padding: '60px 20px', textAlign: 'center', color: '#999' }}>
                  <div style={{ fontSize: 48, marginBottom: 16 }}>📧</div>
                  <p style={{ margin: 0, fontSize: 14 }}>Adiciona blocos para começar</p>
                </div>
              ) : (
                <div style={{ padding: '20px' }}>
                  {blocks.map((block, idx) => (
                    <div
                      key={block.id}
                      onClick={() => setSelectedBlockId(block.id)}
                      style={{
                        marginBottom: idx === blocks.length - 1 ? 0 : 16,
                        padding: '12px',
                        borderRadius: 8,
                        border: selectedBlockId === block.id ? '2px solid #10b981' : '1px solid #e5e7eb',
                        background: selectedBlockId === block.id ? 'rgba(16,185,129,0.05)' : 'transparent',
                        cursor: 'pointer',
                        transition: 'all 0.2s',
                      }}
                    >
                      {renderEmailBlock(block, userId)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Footer Actions */}
          <div
            style={{
              padding: '12px 20px',
              borderTop: '1px solid rgba(255,255,255,0.1)',
              display: 'flex',
              gap: 8,
              justifyContent: 'center',
            }}
          >
            <button
              onClick={() => setShowAIModal(true)}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid rgba(139,92,246,0.5)',
                background: 'rgba(139,92,246,0.15)',
                color: '#a78bfa',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              ✨ AI
            </button>
            <button
              onClick={() => setShowPreviewModal(true)}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'transparent',
                color: '#fff',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <FiEye size={14} /> Preview
            </button>
            {!templateId && <button
              onClick={() => window.location.href = '/dashboard/crm/email-templates'}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid rgba(99,102,241,0.5)',
                background: 'rgba(99,102,241,0.15)',
                color: '#818cf8',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
              title="Abrir biblioteca de templates"
            >
              📁 Templates
            </button>}
            {!templateId && <button
              onClick={async () => {
                if (!subject.trim() || blocks.length === 0) {
                  addToast('Preenche o assunto e adiciona conteúdo ao email', 'error')
                  return
                }

                const name = window.prompt('Nome do template:', title || subject)
                if (name === null) return
                if (!name.trim()) {
                  addToast('O nome do template é obrigatório', 'error')
                  return
                }

                const category = window.prompt('Categoria:', 'Geral')
                if (category === null) return

                try {
                  const html = generateEmailHtmlBody(blocks, subject, preheader)

                  const { error } = await createEmailTemplate({
                    userId,
                    name: name.trim(),
                    category: category.trim() || 'Geral',
                    subject: subject.trim(),
                    body: html,
                    blocks,
                  })

                  if (error) throw error

                  addToast('Template guardado com sucesso!', 'success')
                } catch (err: any) {
                  console.error('[SAVE_EMAIL_TEMPLATE]', err)
                  addToast(
                    'Erro ao guardar template: ' + (err?.message || 'Erro desconhecido'),
                    'error'
                  )
                }
              }}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid rgba(34,197,94,0.5)',
                background: 'rgba(34,197,94,0.15)',
                color: '#86efac',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
              }}
              title="Guardar este email como template"
            >
              💾 Guardar como Template
            </button>}
            <button
              onClick={onClose}
              style={{
                padding: '8px 14px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'transparent',
                color: '#fff',
                fontWeight: 700,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Cancelar
            </button>
            {!templateId && <button
              onClick={async () => {
                if (isBulkMode) {
                  if (!bulkLeadIds || bulkLeadIds.length === 0) {
                    addToast('Seleciona pelo menos 1 lead', 'error')
                    return
                  }
                  if (!bulkEmailCardId) {
                    addToast('Seleciona um cartão (remetente)', 'error')
                    return
                  }
                  if (bulkSendTiming === 'scheduled' && !bulkScheduledAt) {
                    addToast('Escolhe data/hora para agendar', 'error')
                    return
                  }
                  if (!onSendBulkEmail) {
                    addToast('Ação de envio em massa não configurada', 'error')
                    return
                  }
                  try {
                    setSending(true)
                    await onSendBulkEmail(bulkEmailCardId, bulkSendTiming, bulkScheduledAt || undefined)
                    addToast(bulkSendTiming === 'scheduled' ? '✅ Emails agendados!' : '✅ Emails enviados!', 'success')
                    onClose()
                  } catch (e: any) {
                    console.error(e)
                    addToast(e?.message || 'Erro ao enviar/agendar', 'error')
                  } finally {
                    setSending(false)
                  }
                  return
                }

                // Exigir escolha consciente do remetente em cada envio.
                setBulkEmailCardId('')
                setShowSendModal(true)
              }}
              disabled={saving || sending}
              style={{
                padding: '8px 16px',
                borderRadius: 6,
                border: 'none',
                background: '#3b82f6',
                color: '#fff',
                fontWeight: 700,
                fontSize: 12,
                cursor: (saving || sending) ? 'not-allowed' : 'pointer',
                opacity: (saving || sending) ? 0.6 : 1,
              }}
            >
              {sending ? 'A enviar...' : (isBulkMode ? (bulkSendTiming === 'scheduled' ? `⏰ Agendar para ${bulkLeadIds.length} leads` : `✉️ Enviar para ${bulkLeadIds.length} leads`) : '✉️ Enviar')}
            </button>}
            <button
              onClick={handleSave}
              disabled={saving}
              style={{
                padding: '8px 16px',
                borderRadius: 6,
                border: 'none',
                background: '#10b981',
                color: '#fff',
                fontWeight: 700,
                fontSize: 12,
                cursor: saving ? 'not-allowed' : 'pointer',
                opacity: saving ? 0.6 : 1,
              }}
            >
              {saving ? 'A guardar...' : (templateId ? '💾 Guardar alterações ao template' : 'Guardar')}
            </button>
          </div>
        </div>

        {/* COLUNA DIREITA: INSPECTOR */}
        <div
          style={{
            borderLeft: '1px solid rgba(255,255,255,0.1)',
            padding: '16px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <h3 style={{ color: '#fff', fontWeight: 800, margin: 0, fontSize: 13 }}>Propriedades</h3>

          {selectedBlock ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label
                  style={{
                    display: 'block',
                    fontSize: 11,
                    color: 'rgba(255,255,255,0.6)',
                    marginBottom: 4,
                    fontWeight: 700,
                  }}
                >
                  Tipo: {selectedBlock.type}
                </label>
              </div>

              {renderBlockInspector(userId, selectedBlock, (updates) => {
                updateBlock(selectedBlock.id, updates)
              })}

              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button
                  onClick={() => moveBlock(selectedBlock.id, 'up')}
                  style={{
                    flex: 1,
                    padding: '8px',
                    borderRadius: 6,
                    border: '1px solid rgba(255,255,255,0.15)',
                    background: 'rgba(255,255,255,0.05)',
                    color: '#fff',
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  ↑ Subir
                </button>
                <button
                  onClick={() => moveBlock(selectedBlock.id, 'down')}
                  style={{
                    flex: 1,
                    padding: '8px',
                    borderRadius: 6,
                    border: '1px solid rgba(255,255,255,0.15)',
                    background: 'rgba(255,255,255,0.05)',
                    color: '#fff',
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  ↓ Baixar
                </button>
                <button
                  onClick={() => removeBlock(selectedBlock.id)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 6,
                    border: 'none',
                    background: '#ff6b6b',
                    color: '#fff',
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                  }}
                >
                  <FiTrash2 size={14} /> Apagar
                </button>
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', color: 'rgba(255,255,255,0.5)', fontSize: 13 }}>
              Seleciona um bloco para editar
            </div>
          )}
        </div>
      </div>

      {/* MODAL AI */}
      {showAIModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 }}>
          <div style={{ background: '#1e1e2e', borderRadius: 16, padding: 28, maxWidth: 560, width: '100%', border: '1px solid rgba(139,92,246,0.3)' }}>
            
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
              <div>
                <div style={{ fontSize: 18, fontWeight: 900, color: '#fff' }}>✨ Gerar Email com AI</div>
                <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', marginTop: 4 }}>
                  {selectedLeadId
                    ? `Lead seleccionada: ${leads.find((l: any) => l.id === selectedLeadId)?.name || selectedLeadId}`
                    : sendingTo === 'audience' ? 'Modo: Audiência (email genérico)' : 'Modo: Email genérico'}
                </div>
              </div>
              <button onClick={() => { setShowAIModal(false); setAIError(null); setAIPrompt('') }} style={{ background: 'rgba(255,255,255,0.08)', border: 'none', borderRadius: 8, color: '#fff', fontSize: 18, cursor: 'pointer', padding: '4px 10px' }}>✕</button>
            </div>

            {/* Prompt */}
            <div style={{ marginBottom: 16 }}>
              {cardContext?.business_category && (
                <div style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.2)', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>
                  ✅ Contexto detectado do teu cartão: <strong style={{ color: '#10b981' }}>{cardContext.business_category}{cardContext?.business_subcategory ? ` › ${cardContext.business_subcategory}` : ''}</strong>
                  {cardContext.description ? ` — ${cardContext.description.slice(0, 80)}${cardContext.description.length > 80 ? '…' : ''}` : ''}
                </div>
              )}
              <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 6, fontWeight: 700 }}>
                Contexto adicional <span style={{ color: 'rgba(255,255,255,0.4)', fontWeight: 400 }}>(opcional — complementa o contexto do cartão)</span>
              </label>
              <textarea
                value={businessContext}
                onChange={(e) => {
                  setBusinessContext(e.target.value)
                  localStorage.setItem('kardme_business_context', e.target.value)
                }}
                placeholder="Ex: Sou consultor imobiliário na Remax. Vendo imóveis de luxo no Algarve. Os meus clientes são investidores estrangeiros. Preço médio: 500k-2M€. Ofereço visitas virtuais e acompanhamento jurídico completo."
                rows={3}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(16,185,129,0.3)',
                  background: 'rgba(16,185,129,0.06)',
                  color: '#fff',
                  fontSize: 13,
                  resize: 'vertical',
                  boxSizing: 'border-box',
                  marginBottom: 16,
                }}
              />
            </div>

            {/* Prompt */}
            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 6, fontWeight: 700 }}>
                O que queres comunicar? <span style={{ color: 'rgba(255,255,255,0.4)', fontWeight: 400 }}>(opcional — deixa em branco para AI decidir com base no histórico)</span>
              </label>
              <textarea
                value={aiPrompt}
                onChange={(e) => setAIPrompt(e.target.value)}
                placeholder="Ex: faz um follow-up sobre o patch X39, menciona os benefícios de energia e recuperação..."
                rows={4}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.15)',
                  background: 'rgba(255,255,255,0.06)',
                  color: '#fff',
                  fontSize: 13,
                  resize: 'vertical',
                  boxSizing: 'border-box',
                }}
              />
            </div>

            {/* Info */}
            <div style={{ background: 'rgba(139,92,246,0.08)', border: '1px solid rgba(139,92,246,0.2)', borderRadius: 8, padding: '10px 14px', marginBottom: 16, fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>
              {selectedLeadId
                ? '🧠 O AI vai analisar o histórico desta lead e gerar um email personalizado.'
                : '📧 O AI vai gerar um email com base na tua prompt. Para emails personalizados, selecciona uma lead primeiro.'}
            </div>

            {aiError && (
              <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 12, color: '#fca5a5' }}>
                {aiError}
              </div>
            )}

            {/* Botões */}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => { setShowAIModal(false); setAIError(null); setAIPrompt('') }}
                style={{ padding: '10px 16px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.15)', background: 'transparent', color: '#fff', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
              >
                Cancelar
              </button>
              <button
                onClick={async () => {
                  setAIGenerating(true)
                  setAIError(null)
                  try {
                    // Buscar histórico se houver lead seleccionada
                    let leadData: any = null
                    let history: any[] = []

                    if (selectedLeadId) {
                      const lead = leads.find((l: any) => l.id === selectedLeadId)
                      leadData = lead || null

                      const { data: acts } = await supabase
                        .from('lead_activities')
                        .select('*')
                        .eq('lead_id', selectedLeadId)
                        .order('created_at', { ascending: false })
                        .limit(10)
                      history = acts || []
                    }

                    const res = await fetch('/api/crm/generate-message', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        type: 'email_campaign',
                        lead: leadData,
                        history,
                        prompt: aiPrompt.trim() || null,
                        blocks,
                        businessContext: [
                          cardContext?.title ? `Negócio: ${cardContext.title}` : '',
                          cardContext?.business_category ? `Sector: ${cardContext.business_category}` : '',
                          cardContext?.business_subcategory ? `Marca/Especialidade: ${cardContext.business_subcategory}` : '',
                          cardContext?.description ? `Descrição: ${cardContext.description}` : '',
                          businessContext.trim() ? `Contexto adicional: ${businessContext.trim()}` : '',
                        ].filter(Boolean).join('\n') || null,
                      }),
                    })

                    const data = await res.json()
                    if (!res.ok) throw new Error(data.error || 'Erro ao gerar')

                    // Aplicar subject se gerado
                    if (data.subject) setSubject(data.subject)

                    // Converter blocos AI para formato do editor
                    if (data.blocks && data.blocks.length > 0) {
                      const newBlocks = data.blocks.map((b: any, i: number) => ({
                        id: `ai-block-${Date.now()}-${i}`,
                        type: b.type as EmailBlockType,
                        content: b.content || {},
                      }))
                      setBlocks(newBlocks)
                      addToast('✨ Email gerado com sucesso!', 'success')
                      setShowAIModal(false)
                      setAIPrompt('')
                    } else {
                      throw new Error('AI não devolveu blocos válidos')
                    }
                  } catch (e: any) {
                    setAIError(e.message || 'Erro ao gerar email')
                  }
                  setAIGenerating(false)
                }}
                disabled={aiGenerating}
                style={{
                  padding: '10px 20px',
                  borderRadius: 8,
                  border: 'none',
                  background: aiGenerating ? 'rgba(139,92,246,0.4)' : 'linear-gradient(135deg, #7c3aed, #a78bfa)',
                  color: '#fff',
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: aiGenerating ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {aiGenerating ? '⏳ A gerar...' : '✨ Gerar Email'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showPreviewModal && (
        <EmailPreviewModal
          blocks={blocks}
          title={title}
          subject={subject}
          preheader={preheader}
          onClose={() => setShowPreviewModal(false)}
        />
      )}

      {showSendModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
          <div style={{ background: '#0f172a', borderRadius: 12, padding: 24, maxWidth: 500, width: '90%', color: '#fff', maxHeight: '85vh', overflowY: 'auto', boxSizing: 'border-box' }}>
            <h3 style={{ fontSize: 18, fontWeight: 900, marginBottom: 16 }}>📧 Enviar Campanha</h3>

            {canSelectKardmeAudience && (
              <div style={{ marginBottom: 16 }}>
                <label>
                  Origem dos destinatários
                  <select value={kardmeAudience} onChange={event => {
                    setKardmeAudience(event.target.value as KardmeAudience)
                    setKardmeNewsConfirmed(false)
                  }}>
                    <option value="crm">Contactos do meu CRM</option>
                    <option value="platform">Clientes registados no Kardme</option>
                    <option value="both">Ambos</option>
                  </select>
                </label>
              </div>
            )}

            {includeCrm && <div style={{ marginBottom: 20 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 8, color: 'rgba(255,255,255,0.7)' }}>Enviar para:</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input type="radio" name="sendTo" value="audience" checked={sendingTo === 'audience'} onChange={(e) => setSendingTo(e.target.value as any)} />
                  <span>Audiências ({selectedAudiences.size})</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input type="radio" name="sendTo" value="all" checked={sendingTo === 'all'} onChange={(e) => setSendingTo(e.target.value as any)} />
                  <span>
                    {preSelectedLeadIds && preSelectedLeadIds.length > 1
                      ? `Leads selecionadas (${preSelectedLeadIds.length})`
                      : `Todos (${leads.length})`
                    }
                  </span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input type="radio" name="sendTo" value="individual" checked={sendingTo === 'individual'} onChange={(e) => setSendingTo(e.target.value as any)} />
                  <span>Lead específico</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input type="radio" name="sendTo" value="manual" checked={sendingTo === 'manual'} onChange={(e) => setSendingTo(e.target.value as any)} />
                  <span>Email manual</span>
                </label>
              </div>
            </div>}

            {includeCrm && sendingTo === 'audience' && (
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 8, color: 'rgba(255,255,255,0.7)' }}>
                  Selecionar Audiências
                </label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {audiences.map(a => {
                    const count = leads.filter((l: any) => (l.audience_ids || []).includes(a.id)).length
                    const isChecked = selectedAudiences.has(a.id)
                    return (
                      <label key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 8, background: isChecked ? 'rgba(255,255,255,0.08)' : 'transparent', cursor: 'pointer', border: `1.5px solid ${isChecked ? a.color : 'rgba(255,255,255,0.1)'}`, transition: 'all 0.15s' }}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => {
                            const newSet = new Set(selectedAudiences)
                            if (isChecked) newSet.delete(a.id)
                            else newSet.add(a.id)
                            setSelectedAudiences(newSet)
                          }}
                          style={{ accentColor: a.color, width: 15, height: 15 }}
                        />
                        <span style={{ width: 10, height: 10, borderRadius: '50%', background: a.color, display: 'inline-block', flexShrink: 0 }} />
                        <span style={{ fontSize: 13, color: '#fff', fontWeight: isChecked ? 700 : 400, flex: 1 }}>{a.name}</span>
                        <span style={{ fontSize: 11, opacity: 0.5 }}>{count} leads</span>
                      </label>
                    )
                  })}
                  {audiences.length === 0 && (
                    <p style={{ fontSize: 12, opacity: 0.5, fontStyle: 'italic', margin: 0 }}>Sem audiências definidas. Cria-as na Lista de Contactos.</p>
                  )}
                </div>
                {selectedAudiences.size === 0 && audiences.length > 0 && (
                  <p style={{ fontSize: 11, color: '#f59e0b', marginTop: 8, margin: '8px 0 0' }}>⚠️ Seleciona pelo menos uma audiência</p>
                )}
              </div>
            )}

            {includeCrm && sendingTo === 'individual' && (
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 8, color: 'rgba(255,255,255,0.7)' }}>
                  Selecionar lead
                </label>
                <select
                  className="email-campaign-native-select"
                  value={selectedLeadId || ''}
                  onChange={(e) => setSelectedLeadId(e.target.value || null)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: '1px solid rgba(255,255,255,0.15)',
                    fontSize: 14,
                    maxWidth: '100%',
                    overflow: 'visible',
                    height: 42,
                    lineHeight: '22px',
                    appearance: 'auto',
                  }}
                >
                  <option value="">Escolhe um lead</option>
                  {leads.map((lead: any) => (
                    <option key={lead.id} value={lead.id} style={{ whiteSpace: 'normal' }}>
                      {lead.name || lead.email} {lead.email ? `(${lead.email})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {includeCrm && sendingTo === 'manual' && (
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 8, color: 'rgba(255,255,255,0.7)' }}>
                  Email manual
                </label>
                <input
                  type="email"
                  value={manualEmail}
                  onChange={(e) => setManualEmail(e.target.value)}
                  placeholder="cliente@exemplo.com"
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: '1px solid rgba(255,255,255,0.15)',
                    background: 'rgba(255,255,255,0.08)',
                    color: '#fff',
                    fontSize: 14,
                  }}
                />
              </div>
            )}

            {includePlatform && (
              <label style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 16 }}>
                <input type="checkbox" checked={kardmeNewsConfirmed}
                  onChange={event => setKardmeNewsConfirmed(event.target.checked)} />
                Confirmo que esta mensagem se enquadra na autorização para novidades, workshops, formações e atualizações do Kardme.
              </label>
            )}

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 700, marginBottom: 8, color: 'rgba(255,255,255,0.7)' }}>
                📨 Remetente (Cartão)
              </label>
              <select
                className="email-campaign-native-select"
                value={bulkEmailCardId || ''}
                onChange={(e) => setBulkEmailCardId(e.target.value || '')}
                disabled={loadingSenderCards}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.15)',
                  fontSize: 14,
                  height: 42,
                  lineHeight: '22px',
                  appearance: 'auto',
                  opacity: loadingSenderCards ? 0.7 : 1,
                  cursor: loadingSenderCards ? 'not-allowed' : 'pointer',
                }}
              >
                <option value="">
                  {loadingSenderCards ? 'A carregar cartões...' : 'Seleciona um cartão'}
                </option>
                {senderCards.map((c: any) => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.title || c.slug || 'Cartão'}
                  </option>
                ))}
              </select>

              {!loadingSenderCards && senderCards.length === 0 && (
                <p style={{ fontSize: 11, opacity: 0.6, margin: '8px 0 0' }}>
                  Sem cartões encontrados. Cria um cartão primeiro.
                </p>
              )}
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              
              {bulkEmailCardId ? (
                <div style={{
                  padding: '12px 14px',
                  marginBottom: 16,
                  borderRadius: 10,
                  background: 'rgba(6,182,212,0.10)',
                  border: '1px solid rgba(6,182,212,0.35)',
                  color: '#fff',
                  fontSize: 13,
                }}>
                  📧 O email será enviado em nome de:
                  <div style={{
                    fontSize: 17,
                    fontWeight: 800,
                    color: '#22d3ee',
                    marginTop: 6,
                  }}>
                    {senderCards.find((c: any) => c.id === bulkEmailCardId)?.name
                      || senderCards.find((c: any) => c.id === bulkEmailCardId)?.title
                      || senderCards.find((c: any) => c.id === bulkEmailCardId)?.slug
                      || 'Cartão'}
                  </div>
                  <div style={{ marginTop: 6, opacity: 0.7, fontSize: 11 }}>
                    Confirma que este é o remetente correto antes de enviar.
                  </div>
                </div>
              ) : (
                <p style={{ color: '#f87171', fontSize: 12, fontWeight: 700 }}>
                  ⚠️ Escolhe obrigatoriamente o cartão remetente para continuar.
                </p>
              )}

              <button
                type="button"
                onClick={handleSendTest}
                disabled={sendingTest || sending || !bulkEmailCardId}
                style={{
                  flex: 1,
                  padding: '10px 16px',
                  borderRadius: 8,
                  border: '1px solid #22d3ee',
                  background: 'rgba(34,211,238,0.12)',
                  color: '#22d3ee',
                  fontWeight: 700,
                  cursor: sendingTest ? 'wait' : 'pointer',
                  opacity: sendingTest || sending || !bulkEmailCardId ? 0.5 : 1,
                }}
              >
                {sendingTest ? 'A enviar teste...' : '🧪 Enviar teste'}
              </button>
              <button onClick={() => setShowSendModal(false)} disabled={sending} style={{ flex: 1, padding: '10px 16px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.2)', background: 'transparent', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                Cancelar
              </button>
              <button 
                onClick={() => handleSend()} 
                disabled={sending || 
                  (includeCrm && sendingTo === 'audience' && selectedAudiences.size === 0) ||
                  (includeCrm && sendingTo === 'individual' && !selectedLeadId) ||
                  (includeCrm && sendingTo === 'manual' && !manualEmail.trim()) ||
                  (includePlatform && !kardmeNewsConfirmed) ||
                  !bulkEmailCardId
                } 
                style={{ flex: 1, padding: '10px 16px', borderRadius: 8, border: 'none', background: '#3b82f6', color: '#fff', fontWeight: 700, cursor: 'pointer', opacity: sending ? 0.6 : 1 }}>
                {sending ? 'A enviar...' : '✉️ Enviar Agora'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function renderEmailBlocksToHtml(blocks: EmailBlock[], broadcastId?: string): string {
  const blocksHtml = blocks.map(block => {
    const { type, content } = block

    switch (type) {
      case 'text':
        return `<div style="font-size: ${content.fontSize || 16}px; color: ${content.color || '#111827'}; text-align: ${content.align || 'left'}; font-weight: ${content.fontWeight || 400}; line-height: 1.6; white-space: pre-wrap; word-break: break-word;">${content.html || content.text || ''}</div>`

      case 'image':
        return content.url ? `<img src="${content.url}" alt="${content.alt || ''}" style="width: ${content.width || '100%'}; border-radius: ${content.borderRadius || 0}px; display: block; max-width: 100%; height: auto;" />` : `<div style="width: 100%; height: 200px; background: #f3f4f6; border-radius: ${content.borderRadius || 0}px;"></div>`

      case 'button':
        return `<a href="${content.url || '#'}" style="display: inline-block; padding: ${content.padding || '12px 24px'}; background: ${content.bgColor || '#3b82f6'}; color: ${content.textColor || '#fff'}; text-decoration: none; border-radius: ${content.borderRadius || 4}px; font-weight: ${content.fontWeight || 600};">${content.text || 'Clique aqui'}</a>`

      case 'divider':
        return `<hr style="border: none; border-top: ${content.thickness || 1}px solid ${content.color || '#e5e7eb'}; margin: ${content.margin || '20px'} 0;" />`

      case 'spacer':
        return `<div style="height: ${content.height || 20}px;"></div>`

      case 'video': {
        let videoLink = content.videoUrl || '#'
        if (content.isTrackable && content.previewId) {
          videoLink = `https://www.kardme.com/video-preview/${content.previewId}?lead={{leadId}}&broadcastId=${broadcastId || ''}`
        } else if (content.previewId) {
          videoLink = `https://www.kardme.com/video-preview/${content.previewId}`
        }

        if (!content.thumbnail) {
          return `<div style="width: 100%; height: 200px; background: #f3f4f6; border-radius: 8px; display: flex; align-items: center; justify-content: center; color: #999;">Vídeo</div>`
        }

        return `
          <div style="text-align: ${content.align || 'center'}; padding: 16px 0;">
            <a href="${videoLink}" target="_blank" style="display: inline-block; text-decoration: none;">
              <div style="position: relative; display: inline-block; width: 100%; max-width: 500px;">
                <img src="${content.thumbnail}" alt="Video" style="display: block; width: 100%; border-radius: 8px; margin: 0 auto;" />
                <div style="position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 64px; height: 64px; border-radius: 50%; background: rgba(16, 185, 129, 0.92); color: #fff; font-size: 32px; line-height: 64px; text-align: center; pointer-events: none;">▶</div>
              </div>
            </a>
            <div style="text-align: center; margin-top: 12px;">
              <a href="${videoLink}" target="_blank" style="display: inline-block; background: #10b981; color: #fff; padding: 10px 16px; border-radius: 8px; font-weight: 700; text-decoration: none; font-size: 14px;">Ver vídeo</a>
            </div>
          </div>
        `
      }
      case 'table': {
        const tableHeaders = (content.headers || []).map((h: string) =>
          `<th style="padding: 10px 14px; background: ${content.headerBg || '#1e293b'}; color: ${content.headerColor || '#ffffff'}; text-align: left; font-weight: 700; border: 1px solid ${content.borderColor || '#e5e7eb'};">${h}</th>`
        ).join('')
        const tableRows = (content.rows || []).map((row: string[], ri: number) =>
          `<tr>${row.map((cell: string) =>
            `<td style="padding: 10px 14px; background: ${ri % 2 === 0 ? (content.rowBg || '#ffffff') : (content.rowAltBg || '#f9fafb')}; border: 1px solid ${content.borderColor || '#e5e7eb'}; color: #111827;">${cell}</td>`
          ).join('')}</tr>`
        ).join('')
        return `<div style="overflow-x: auto; padding-top: ${content.paddingTop || 0}px; padding-bottom: ${content.paddingBottom || 0}px;"><table style="width: 100%; border-collapse: collapse; font-size: ${content.fontSize || 14}px;"><thead><tr>${tableHeaders}</tr></thead><tbody>${tableRows}</tbody></table></div>`
      }

      default:
        return ''
    }
  }).join('')

  // Footer com unsubscribe
  const footer = `
    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 40px 0 20px 0;" />
    <div style="text-align: center; font-size: 12px; color: #6b7280; line-height: 1.6;">
      <p style="margin: 0 0 10px 0;">Kardme © 2026. Todos os direitos reservados.</p>
      <p style="margin: 0;">
        <a href="{UNSUBSCRIBE_URL}" style="color: #3b82f6; text-decoration: none;">Unsubscribe</a> | 
        <a href="{MANAGE_PREFERENCES_URL}" style="color: #3b82f6; text-decoration: none;">Manage Preferences</a>
      </p>
    </div>
  `

  const html = `<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <style>
    body { margin: 0; padding: 0; background-color: #f9fafb; font-family: Arial, sans-serif; }
    .email-wrapper { width: 100%; background-color: #f9fafb; padding: 20px 0; }
    .email-container { max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden; padding: 32px 24px; box-sizing: border-box; }
    img { max-width: 100%; height: auto; display: block; }
    @media only screen and (max-width: 600px) {
      .email-container { padding: 24px 16px !important; border-radius: 0 !important; }
    }
  </style>
</head>
<body>
  <div class="email-wrapper">
    <div class="email-container">
      ${blocksHtml}
      ${footer}
    </div>
  </div>
</body>
</html>`

  return html
}

function renderEmailBlock(block: EmailBlock, userId: string) {
  const { type, content } = block

  switch (type) {
    case 'text':
      return (
        <div
          style={{
            fontSize: content.fontSize || 16,
            color: content.color || '#111827',
            textAlign: content.align || 'left',
            fontWeight: content.fontWeight || 400,
            lineHeight: 1.6,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {content.html ? <div dangerouslySetInnerHTML={{ __html: content.html }} /> : content.text}
        </div>
      )

    case 'image':
      return content.url ? (
        <img
          src={content.url}
          alt={content.alt || ''}
          style={{
            width: content.width || '100%',
            borderRadius: content.borderRadius || 0,
            display: 'block',
            maxWidth: '100%',
            height: 'auto',
          }}
        />
      ) : (
        <div
          style={{
            width: '100%',
            height: 200,
            background: '#f3f4f6',
            borderRadius: content.borderRadius || 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#999',
            fontSize: 14,
          }}
        >
          Sem imagem
        </div>
      )

    case 'video':
      return (
        <div
          style={{
            width: content.width || '100%',
            margin: '0 auto',
            textAlign: content.align || 'center',
            padding: '16px 0',
          }}
        >
          <div
            style={{
              position: 'relative',
              display: 'inline-block',
              width: '100%',
              maxWidth: 500,
              borderRadius: 8,
              overflow: 'hidden',
              background: '#000',
            }}
          >
            {content.thumbnail ? (
              <img
                src={content.thumbnail}
                alt="Video thumbnail"
                style={{
                  width: '100%',
                  height: 'auto',
                  display: 'block',
                }}
                onError={(e) => {
                  const target = e.currentTarget as HTMLImageElement
                  target.style.display = 'none'
                  const fallback = target.nextElementSibling as HTMLElement | null
                  if (fallback) fallback.style.display = 'block'
                }}
              />
            ) : null}

            <video
              src={content.videoUrl}
              style={{
                width: '100%',
                display: content.thumbnail ? 'none' : 'block',
                background: '#000',
              }}
              controls
            />

            <div
              style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                width: 60,
                height: 60,
                background: 'rgba(16, 185, 129, 0.9)',
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 28,
                pointerEvents: 'none',
              }}
            >
              ▶️
            </div>
          </div>
        </div>
      )

    case 'button':
      return (
        <div style={{ textAlign: content.align || 'center' }}>
          <a
            href={content.url || '#'}
            style={{
              display: 'inline-block',
              padding: '12px 24px',
              backgroundColor: content.backgroundColor || '#10b981',
              color: content.textColor || '#ffffff',
              textDecoration: 'none',
              borderRadius: content.borderRadius || 6,
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            {content.text}
          </a>
        </div>
      )

    case 'divider':
      return (
        <div
          style={{
            height: content.thickness || 1,
            background: content.color || '#e5e7eb',
            margin: `${content.marginTop || 0}px 0 ${content.marginBottom || 0}px`,
          }}
        />
      )

    case 'spacer':
      return <div style={{ height: content.height || 24 }} />

    case 'table':
      return (
        <div style={{ overflowX: 'auto', paddingTop: content.paddingTop || 0, paddingBottom: content.paddingBottom || 0 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: content.fontSize || 14 }}>
            <thead>
              <tr>
                {(content.headers || []).map((h: string, i: number) => (
                  <th key={i} style={{ padding: '10px 14px', background: content.headerBg || '#1e293b', color: content.headerColor || '#fff', textAlign: 'left', fontWeight: 700, border: `1px solid ${content.borderColor || '#e5e7eb'}` }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(content.rows || []).map((row: string[], ri: number) => (
                <tr key={ri}>
                  {row.map((cell: string, ci: number) => (
                    <td key={ci} style={{ padding: '10px 14px', background: ri % 2 === 0 ? (content.rowBg || '#fff') : (content.rowAltBg || '#f9fafb'), border: `1px solid ${content.borderColor || '#e5e7eb'}`, color: '#111827' }}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )

    default:
      return <div>Bloco desconhecido</div>
  }
}

function renderBlockInspector(
  userId: string,
  block: EmailBlock,
  onUpdate: (updates: Record<string, any>) => void
) {
  const { type, content } = block

  switch (type) {
    case 'text':
      return (
        <EmailTextBlockEditor
          key={block.id}
          content={content.html || ''}
          onChange={(html) => onUpdate({ html })}
          placeholder="Escreve o teu texto..."
          onInsertVariable={(fn) => { (window as any).__kardmeInsertVar = fn }}
        />
      )

    case 'image':
      return (
        <>
          <ImageUploadInput
            userId={userId}
            currentUrl={content.url}
            onUpload={(url) => onUpdate({ url })}
          />

          <div style={{ marginTop: 16 }}>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Alt text
            </label>
            <input
              type="text"
              value={content.alt || ''}
              onChange={(e) => onUpdate({ alt: e.target.value })}
              placeholder="Descrição da imagem"
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 12,
              }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Largura
            </label>
            <input
              type="text"
              value={content.width || '100%'}
              onChange={(e) => onUpdate({ width: e.target.value })}
              placeholder="100% ou 300px"
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 12,
              }}
            />
          </div>
        </>
      )

    case 'button':
      return (
        <>
          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Texto do botão
            </label>
            <input
              type="text"
              value={content.text || ''}
              onChange={(e) => onUpdate({ text: e.target.value })}
              placeholder="Ex: Clica aqui"
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 12,
              }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              URL
            </label>
            <input
              type="text"
              value={content.url || ''}
              onChange={(e) => onUpdate({ url: e.target.value })}
              placeholder="https://..."
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 12,
              }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Cor de fundo
            </label>
            <input
              type="color"
              value={content.backgroundColor || '#10b981'}
              onChange={(e) => onUpdate({ backgroundColor: e.target.value })}
              style={{
                width: '100%',
                height: 40,
                borderRadius: 6,
                border: 'none',
                cursor: 'pointer',
              }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Cor do texto
            </label>
            <input
              type="color"
              value={content.textColor || '#ffffff'}
              onChange={(e) => onUpdate({ textColor: e.target.value })}
              style={{
                width: '100%',
                height: 40,
                borderRadius: 6,
                border: 'none',
                cursor: 'pointer',
              }}
            />
          </div>
        </>
      )

    case 'video':
      return (
        <>
          <div style={{ marginBottom: 16 }}>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              URL do Vídeo (YouTube, Vimeo ou Upload)
            </label>
            <input
              type="text"
              value={content.videoUrl || ''}
              onChange={(e) => onUpdate({ ...content, videoUrl: e.target.value })}
              placeholder="https://youtube.com/watch?v=... ou https://vimeo.com/..."
              onBlur={async (e) => {
                const url = e.currentTarget.value.trim()
                if (!url) return
                
                const info = parseVideoLink(url)
                if (info.type === 'youtube' || info.type === 'vimeo') {
                  const thumb = await generateThumbnailFromVideoUrl(url, userId)
                  
                  // Se isTrackable, criar previewId
                  let previewId = undefined
                  if (content.isTrackable) {
                    try {
                      const res = await fetch('/api/crm/video-preview/create', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'x-user-id': userId },
                        body: JSON.stringify({
                          video_url: url,
                          thumbnail_url: thumb,
                          title: 'YouTube Video',
                        }),
                      })
                      const data = await res.json()
                      console.log('[VIDEO TRACK] create status:', res.status)
                      console.log('[VIDEO TRACK] create response:', data)
                      previewId = data.id || data?.previewId || data?.data?.id
                    } catch (err) {
                      console.error('Erro ao criar preview:', err)
                    }
                  }
                  
                  onUpdate({ videoUrl: url, thumbnail: thumb || undefined, previewId })
                } else if (info.type === 'upload') {
                  onUpdate({ videoUrl: url })
                }
              }}
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 12,
              }}
            />
          </div>

          <VideoUploadInput
            userId={userId}
            currentUrl={content.videoUrl}
            onUpload={(data) => onUpdate({ videoUrl: data.videoUrl, thumbnail: data.thumbnail, previewId: data.previewId })}
          />

          {content.videoUrl && (
            <ImageUploadInput
              userId={userId}
              currentUrl={content.thumbnail}
              onUpload={(url) => onUpdate({ thumbnail: url })}
            />
          )}

          <div style={{ marginTop: 16 }}>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Thumbnail (URL)
            </label>
            <input
              type="text"
              value={content.thumbnail || ''}
              onChange={(e) => onUpdate({ thumbnail: e.target.value })}
              placeholder="https://... (imagem de capa)"
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 12,
              }}
            />
          </div>

          <div style={{ marginTop: 16 }}>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Largura
            </label>
            <input
              type="text"
              value={content.width || '100%'}
              onChange={(e) => onUpdate({ width: e.target.value })}
              placeholder="100% ou 500px"
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 12,
              }}
            />
          </div>

          <div style={{ marginTop: 16 }}>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Alinhamento
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              {(['left', 'center', 'right'] as const).map((align) => (
                <button
                  key={align}
                  onClick={() => onUpdate({ align })}
                  style={{
                    flex: 1,
                    padding: '6px 8px',
                    borderRadius: 4,
                    border: 'none',
                    background: content.align === align ? 'rgba(16,185,129,0.3)' : 'rgba(255,255,255,0.1)',
                    color: '#fff',
                    fontSize: 11,
                    cursor: 'pointer',
                    fontWeight: content.align === align ? 700 : 400,
                  }}
                >
                  {align === 'left' ? '⬅️' : align === 'center' ? '⬇️' : '➡️'} {align}
                </button>
              ))}
            </div>
          </div>
        </>
      )

    case 'divider':
      return (
        <>
          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Cor
            </label>
            <input
              type="color"
              value={content.color || '#e5e7eb'}
              onChange={(e) => onUpdate({ color: e.target.value })}
              style={{
                width: '100%',
                height: 40,
                borderRadius: 6,
                border: 'none',
                cursor: 'pointer',
              }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Espessura: {content.thickness || 1}px
            </label>
            <input
              type="range"
              min="1"
              max="4"
              value={content.thickness || 1}
              onChange={(e) => onUpdate({ thickness: parseInt(e.target.value) })}
              style={{ width: '100%' }}
            />
          </div>
        </>
      )

    case 'spacer':
      return (
        <div>
          <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
            Altura: {content.height || 24}px
          </label>
          <input
            type="range"
            min="8"
            max="64"
            step="4"
            value={content.height || 24}
            onChange={(e) => onUpdate({ height: parseInt(e.target.value) })}
            style={{ width: '100%' }}
          />
        </div>
      )

    case 'table':
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Cabeçalhos (separados por vírgula)
            </label>
            <input
              type="text"
              value={(content.headers || []).join(', ')}
              onChange={(e) => onUpdate({ headers: e.target.value.split(',').map((h: string) => h.trim()) })}
              onKeyDown={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 12,
                boxSizing: 'border-box' as const,
              }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Linhas (uma por linha, colunas separadas por |)
            </label>
            <textarea
              value={(content.rows || []).map((r: string[]) => r.join(' | ')).join('\n')}
              onChange={(e) => onUpdate({ rows: e.target.value.split('\n').map((r: string) => r.split('|').map((c: string) => c.trim())) })}
              onKeyDown={(e) => e.stopPropagation()}
              rows={6}
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.15)',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 12,
                boxSizing: 'border-box' as const,
                resize: 'vertical' as const,
              }}
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
                Cor cabeçalho
              </label>
              <input
                type="color"
                value={content.headerBg || '#1e293b'}
                onChange={(e) => onUpdate({ headerBg: e.target.value })}
                style={{ width: '100%', height: 36, borderRadius: 6, border: 'none', cursor: 'pointer' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
                Texto cabeçalho
              </label>
              <input
                type="color"
                value={content.headerColor || '#ffffff'}
                onChange={(e) => onUpdate({ headerColor: e.target.value })}
                style={{ width: '100%', height: 36, borderRadius: 6, border: 'none', cursor: 'pointer' }}
              />
            </div>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 12, color: 'rgba(255,255,255,0.7)', marginBottom: 4, fontWeight: 700 }}>
              Tamanho do texto: {content.fontSize || 14}px
            </label>
            <input
              type="range"
              min="10"
              max="20"
              value={content.fontSize || 14}
              onChange={(e) => onUpdate({ fontSize: parseInt(e.target.value) })}
              style={{ width: '100%' }}
            />
          </div>
        </div>
      )

    default:
      return null
  }
}
