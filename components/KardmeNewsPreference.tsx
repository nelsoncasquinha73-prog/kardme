'use client'

import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabaseClient'
import { KARDME_NEWS_TEXT, KARDME_NEWS_VERSION } from '@/lib/crm/kardmeNews'

async function requestPreference(optedIn?: boolean) {
  const { data } = await supabase.auth.getSession()
  if (!data.session) throw new Error('Sessão inválida.')
  const response = await fetch('/api/kardme/email-preference', {
    method: optedIn === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${data.session.access_token}`,
      'Content-Type': 'application/json',
    },
    body: optedIn === undefined ? undefined : JSON.stringify({ optedIn, version: KARDME_NEWS_VERSION }),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result.optedIn === true
}

export default function KardmeNewsPreference() {
  const [optedIn, setOptedIn] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    requestPreference()
      .then(value => { if (active) setOptedIn(value) })
      .catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [])

  async function save(value: boolean) {
    setSaving(true)
    setError(false)
    try {
      setOptedIn(await requestPreference(value))
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section style={{ marginTop: 32 }}>
      <h2>Comunicações do Kardme</h2>
      <label style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <input type="checkbox" checked={optedIn === true} disabled={optedIn === null || saving}
          onChange={event => void save(event.target.checked)} />
        {KARDME_NEWS_TEXT}
      </label>
      {saving && <p role="status">A guardar…</p>}
      {error && <p role="alert">Não foi possível {optedIn === null ? 'consultar' : 'guardar'} a preferência.</p>}
    </section>
  )
}
