import Link from 'next/link'
import KardmeNewsPreference from '@/components/KardmeNewsPreference'

export default function SettingsPage() {
  return (
    <div className="dashboard-wrap">
      <div style={{ position: 'relative', zIndex: 1 }}>
        <div className="dashboard-header">
          <div>
            <h1 className="dashboard-title">Definições</h1>
            <p className="dashboard-subtitle">Configurar preferências da conta e segurança.</p>
          </div>
          <Link className="btn-secondary" href="/dashboard">
            ← Voltar
          </Link>
        </div>

        <KardmeNewsPreference />
      </div>
    </div>
  )
}
