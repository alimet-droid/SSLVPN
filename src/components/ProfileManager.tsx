import React, { useState } from 'react';
import {
  Activity,
  Check,
  Edit3,
  Plus,
  Shield,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import type { AuthMethod, PerAppMode, ProbeResult, VpnProfile, VpnProfileDraft } from '../types/vpn';
import {
  AUTH_METHOD_LABELS,
  PER_APP_MODE_LABELS,
  PRESET_ANDROID_APPS,
} from '../types/vpn';

interface ProfileManagerProps {
  profiles: VpnProfile[];
  activeProfileId: string | null;
  editingProfile: VpnProfile | 'new' | null;
  onStartEdit: (profile: VpnProfile | 'new' | null) => void;
  onSelectProfile: (profileId: string) => void;
  onSaveProfile: (draft: VpnProfileDraft, existingId?: string) => Promise<void>;
  onDeleteProfile: (profileId: string) => Promise<void>;
  onProbeRaw: (host: string, port: number, realm: string) => Promise<ProbeResult>;
}

const EMPTY_DRAFT: VpnProfileDraft = {
  name: '',
  host: '',
  port: 443,
  realm: '',
  username: '',
  authMethod: 'password',
  trustedCert: '',
  useDtls: true,
  splitTunnel: true,
  alwaysOn: false,
  autoReconnect: true,
  ignoreInvalidCert: false,
  pinnedShortcut: true,
  quickTileEnabled: false,
  quickTileLabel: '',
  perAppMode: 'auto_connect',
  autoTriggerApps: [],
  bypassNetworks: [],
  shortcutOrder: 1,
  lastLatencyMs: 0,
  notes: '',
};

export const ProfileManager: React.FC<ProfileManagerProps> = ({
  profiles,
  activeProfileId,
  editingProfile,
  onStartEdit,
  onSelectProfile,
  onSaveProfile,
  onDeleteProfile,
  onProbeRaw,
}) => {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">
            Bağımsız SSL VPN Profilleri
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Kullanıcı adı ve parola ile bağlanan SSL VPN profilleri, uygulama tetikleyicileri ve güvenilen Wi-Fi pas geçme kuralları.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onStartEdit('new')}
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl bg-[#D92D20] text-white text-sm font-medium hover:bg-[#B42318] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          Yeni Profil Ekle
        </button>
      </div>

      {profiles.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-10 text-center">
          <Shield className="w-8 h-8 mx-auto text-slate-400" />
          <p className="mt-3 text-sm font-medium text-slate-800 dark:text-slate-200">
            Kayıtlı profil bulunamadı
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            İş yerinizin FortiGate SSL VPN bilgilerini girerek başlayın.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {profiles.map((profile) => {
            const isSelected = activeProfileId === profile.id;
            return (
              <article
                key={profile.id}
                className={`rounded-2xl bg-white dark:bg-[#111827] border p-5 transition-colors ${
                  isSelected
                    ? 'border-slate-900 dark:border-slate-300'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onSelectProfile(profile.id)}
                    className="text-left min-w-0 flex-1"
                  >
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {profile.name}
                    </h2>
                    <p className="mt-0.5 text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                      {profile.host}:{profile.port}
                      {profile.realm ? `/${profile.realm}` : ''}
                    </p>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onStartEdit(profile)}
                      aria-label={`${profile.name} düzenle`}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    {confirmDeleteId === profile.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={async () => {
                            await onDeleteProfile(profile.id);
                            setConfirmDeleteId(null);
                          }}
                          className="min-h-[40px] px-2.5 rounded-lg bg-red-600 text-white text-xs font-medium"
                        >
                          Sil
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[40px] px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs"
                        >
                          İptal
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(profile.id)}
                        aria-label={`${profile.name} sil`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Unboxed Metadata Line (Zero-Pill Discipline) */}
                <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <span>{AUTH_METHOD_LABELS[profile.authMethod]}</span>
                  <span aria-hidden="true">·</span>
                  <span>{profile.useDtls ? 'DTLS' : 'TLS'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{profile.splitTunnel ? 'Split Tunnel' : 'Tam Tünel'}</span>
                  {profile.quickTileEnabled && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-slate-800 dark:text-slate-200 font-medium">
                        Quick Settings: {profile.quickTileLabel || profile.name}
                      </span>
                    </>
                  )}
                </div>

                {/* Per-App & Bypass Network Summary */}
                <div className="mt-4 pt-3.5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <p className="text-slate-400 dark:text-slate-500">Otomatik Uygulamalar</p>
                    <p className="mt-0.5 text-slate-700 dark:text-slate-300 truncate">
                      {profile.perAppMode === 'off'
                        ? 'Kapalı'
                        : profile.autoTriggerApps.length > 0
                          ? `${profile.autoTriggerApps.length} uygulama tanımlı`
                          : 'Seçili uygulama yok'}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-400 dark:text-slate-500">Pas Geçilen Wi-Fi Ağları</p>
                    <p className="mt-0.5 text-slate-700 dark:text-slate-300 truncate">
                      {profile.bypassNetworks.length > 0
                        ? profile.bypassNetworks.join(', ')
                        : 'Tanımlı güvenilen ağ yok'}
                    </p>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {editingProfile && (
        <ProfileEditorSheet
          initialProfile={editingProfile === 'new' ? null : editingProfile}
          nextOrder={profiles.length + 1}
          onClose={() => onStartEdit(null)}
          onSave={onSaveProfile}
          onProbeRaw={onProbeRaw}
        />
      )}
    </div>
  );
};

interface ProfileEditorSheetProps {
  initialProfile: VpnProfile | null;
  nextOrder: number;
  onClose: () => void;
  onSave: (draft: VpnProfileDraft, existingId?: string) => Promise<void>;
  onProbeRaw: (host: string, port: number, realm: string) => Promise<ProbeResult>;
}

const ProfileEditorSheet: React.FC<ProfileEditorSheetProps> = ({
  initialProfile,
  nextOrder,
  onClose,
  onSave,
  onProbeRaw,
}) => {
  const [draft, setDraft] = useState<VpnProfileDraft>(() =>
    initialProfile
      ? {
          name: initialProfile.name,
          host: initialProfile.host,
          port: initialProfile.port,
          realm: initialProfile.realm,
          username: initialProfile.username,
          authMethod: initialProfile.authMethod,
          trustedCert: initialProfile.trustedCert,
          useDtls: initialProfile.useDtls,
          splitTunnel: initialProfile.splitTunnel,
          alwaysOn: initialProfile.alwaysOn,
          autoReconnect: initialProfile.autoReconnect,
          ignoreInvalidCert: initialProfile.ignoreInvalidCert,
          pinnedShortcut: initialProfile.pinnedShortcut,
          quickTileEnabled: initialProfile.quickTileEnabled,
          quickTileLabel: initialProfile.quickTileLabel,
          perAppMode: initialProfile.perAppMode,
          autoTriggerApps: [...initialProfile.autoTriggerApps],
          bypassNetworks: [...initialProfile.bypassNetworks],
          shortcutOrder: initialProfile.shortcutOrder,
          lastLatencyMs: initialProfile.lastLatencyMs,
          notes: initialProfile.notes,
        }
      : { ...EMPTY_DRAFT, shortcutOrder: Math.min(100, nextOrder) },
  );

  const [customAppInput, setCustomAppInput] = useState('');
  const [ssidInput, setSsidInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const togglePresetApp = (pkg: string) => {
    setDraft((prev) => {
      if (prev.autoTriggerApps.includes(pkg)) {
        return { ...prev, autoTriggerApps: prev.autoTriggerApps.filter((item) => item !== pkg) };
      }
      if (prev.autoTriggerApps.length >= 10) return prev;
      return { ...prev, autoTriggerApps: [...prev.autoTriggerApps, pkg] };
    });
  };

  const addCustomApp = () => {
    const clean = customAppInput.trim();
    if (!clean || clean.length < 2 || draft.autoTriggerApps.length >= 10) return;
    if (!draft.autoTriggerApps.includes(clean)) {
      setDraft((prev) => ({ ...prev, autoTriggerApps: [...prev.autoTriggerApps, clean] }));
    }
    setCustomAppInput('');
  };

  const addBypassNetwork = () => {
    const clean = ssidInput.trim().slice(0, 64);
    if (!clean || draft.bypassNetworks.length >= 10) return;
    if (!draft.bypassNetworks.some((n) => n.toLowerCase() === clean.toLowerCase())) {
      setDraft((prev) => ({ ...prev, bypassNetworks: [...prev.bypassNetworks, clean] }));
    }
    setSsidInput('');
  };

  const removeBypassNetwork = (ssid: string) => {
    setDraft((prev) => ({
      ...prev,
      bypassNetworks: prev.bypassNetworks.filter((item) => item !== ssid),
    }));
  };

  const handleLiveCertFetch = async () => {
    if (!draft.host.trim()) {
      setProbeMessage('Önce geçerli bir sunucu adresi girin.');
      return;
    }
    setProbing(true);
    setProbeMessage(null);
    try {
      const res = await onProbeRaw(draft.host, draft.port, draft.realm);
      if (res.reachable) {
        setDraft((prev) => ({
          ...prev,
          trustedCert: res.sha256Fingerprint || prev.trustedCert,
          lastLatencyMs: res.latencyMs ?? prev.lastLatencyMs,
        }));
        setProbeMessage(
          `Erişildi (${res.latencyMs} ms) — ${res.certSubject || res.host}${res.sha256Fingerprint ? ' · SHA-256 parmak izi dolduruldu.' : ''}`,
        );
      } else {
        setProbeMessage(res.error || 'Sunucuya erişilemedi.');
      }
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanHost = draft.host.trim().replace(/^https?:\/\//i, '').split('/')[0];
    if (!draft.name.trim()) {
      setErrorMessage('Lütfen profil adı girin.');
      return;
    }
    if (!cleanHost || !/^[a-zA-Z0-9.-]+$/.test(cleanHost)) {
      setErrorMessage('Geçerli bir Fortinet sunucu adresi veya IPv4 girin (örn. vpn.sirketiniz.com).');
      return;
    }

    setSaving(true);
    try {
      await onSave({ ...draft, host: cleanHost }, initialProfile?.id);
      onClose();
    } catch {
      setErrorMessage('Profil kaydedilirken bir hata oluştu.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end lg:items-center justify-center bg-black/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="SSL VPN Profil Düzenleyici"
    >
      <div className="w-full lg:max-w-2xl max-h-[92vh] flex flex-col rounded-t-3xl lg:rounded-3xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
        {/* Top Sheet Handle + Header */}
        <div className="px-6 pt-3 pb-4 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mb-3 lg:hidden" />
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {initialProfile ? 'SSL VPN Profilini Düzenle' : 'Yeni Fortinet SSL VPN Profili'}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Form Body */}
        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-6 flex-1">
          {errorMessage && (
            <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 px-4 py-3 text-xs font-medium text-red-700 dark:text-red-300">
              {errorMessage}
            </div>
          )}

          {/* Section 1: Core FortiGate SSL VPN Parameters */}
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              1. FortiGate Bağlantı Bilgileri
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Profil Adı
                </label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="Örn: Merkez Ofis SSL VPN"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Remote Gateway (Sunucu Adresi)
                </label>
                <input
                  type="text"
                  required
                  maxLength={253}
                  value={draft.host}
                  onChange={(e) => setDraft({ ...draft, host: e.target.value })}
                  placeholder="vpn.sirketiniz.com"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  SSL VPN Portu
                </label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={draft.port}
                  onChange={(e) => setDraft({ ...draft, port: Number(e.target.value) })}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Realm / Portal Yolu (Opsiyonel)
                </label>
                <input
                  type="text"
                  maxLength={100}
                  value={draft.realm}
                  onChange={(e) => setDraft({ ...draft, realm: e.target.value })}
                  placeholder="calisan"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Kullanıcı Adı (Parola bulutta saklanmaz)
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={draft.username}
                  onChange={(e) => setDraft({ ...draft, username: e.target.value })}
                  placeholder="ad.soyad"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Kimlik Doğrulama Yöntemi
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(['password', 'fortitoken', 'saml', 'cert'] as AuthMethod[]).map((method) => (
                    <button
                      key={method}
                      type="button"
                      onClick={() => setDraft({ ...draft, authMethod: method })}
                      className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-medium border transition-colors ${
                        draft.authMethod === method
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {method === 'password'
                        ? 'Parola'
                        : method === 'fortitoken'
                          ? 'FortiToken'
                          : method === 'saml'
                            ? 'SAML SSO'
                            : 'Sertifika'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="sm:col-span-2">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    Güvenilen Sertifika Parmak İzi (SHA-256)
                  </label>
                  <button
                    type="button"
                    onClick={handleLiveCertFetch}
                    disabled={probing}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D92D20] dark:text-red-400 hover:underline"
                  >
                    <Activity className="w-3.5 h-3.5" />
                    {probing ? 'Alınıyor...' : 'Sunucudan Otomatik Çek'}
                  </button>
                </div>
                <input
                  type="text"
                  maxLength={128}
                  value={draft.trustedCert}
                  onChange={(e) => setDraft({ ...draft, trustedCert: e.target.value })}
                  placeholder="openfortivpn trusted-cert SHA-256 (opsiyonel)"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
                {probeMessage && (
                  <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">{probeMessage}</p>
                )}
              </div>
            </div>
          </div>

          {/* Section 2: Tunnel & Quick Settings Tile */}
          <div className="pt-5 border-t border-slate-100 dark:border-slate-800 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              2. Tünel & Android Quick Settings Karesi
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { key: 'useDtls', label: 'DTLS Hızlandırma (UDP)' },
                { key: 'splitTunnel', label: 'Split Tunnel (Bölünmüş Tünel)' },
                { key: 'alwaysOn', label: 'Always-On VPN (Her Zaman Açık)' },
                { key: 'autoReconnect', label: 'Ağ Değişiminde Yeniden Bağlan' },
                { key: 'ignoreInvalidCert', label: 'Öz-İmzalı Sertifika Uyarısını Gizle' },
                { key: 'pinnedShortcut', label: 'Hızlı Kısayol Karolarına Sabitle' },
                { key: 'quickTileEnabled', label: 'Android Quick Settings Karesi Aktif' },
              ].map(({ key, label }) => {
                const checked = Boolean(draft[key as keyof VpnProfileDraft]);
                return (
                  <label
                    key={key}
                    className="flex items-center justify-between gap-3 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60 cursor-pointer"
                  >
                    <span className="text-xs font-medium text-slate-800 dark:text-slate-200">{label}</span>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })}
                      className="w-4 h-4 accent-[#D92D20] rounded"
                    />
                  </label>
                );
              })}

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Quick Settings Kare Etiketi (maks 24 karakter)
                </label>
                <input
                  type="text"
                  maxLength={24}
                  value={draft.quickTileLabel}
                  onChange={(e) => setDraft({ ...draft, quickTileLabel: e.target.value })}
                  placeholder="Örn: Ofis VPN"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
          </div>

          {/* Section 3: Per-App Auto-VPN Trigger Rules */}
          <div className="pt-5 border-t border-slate-100 dark:border-slate-800 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                3. Uygulama Bazlı Otomatik VPN ({draft.autoTriggerApps.length}/10)
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Seçtiğiniz Android uygulamaları açıldığında VPN otomatik başlatılır.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(['off', 'auto_connect', 'split_only'] as PerAppMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setDraft({ ...draft, perAppMode: mode })}
                  className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-medium border text-left sm:text-center transition-colors ${
                    draft.perAppMode === mode
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {PER_APP_MODE_LABELS[mode]}
                </button>
              ))}
            </div>

            {draft.perAppMode !== 'off' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {PRESET_ANDROID_APPS.map((app) => {
                    const selected = draft.autoTriggerApps.includes(app.packageName);
                    return (
                      <button
                        key={app.packageName}
                        type="button"
                        onClick={() => togglePresetApp(app.packageName)}
                        className={`min-h-[44px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors ${
                          selected
                            ? 'bg-red-50/70 dark:bg-red-950/30 border-red-300 dark:border-red-800 text-slate-900 dark:text-slate-100'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="block text-xs font-medium truncate">{app.label}</span>
                          <span className="block text-[11px] font-mono text-slate-400 truncate">
                            {app.packageName}
                          </span>
                        </span>
                        {selected && <Check className="w-4 h-4 text-[#D92D20] shrink-0" />}
                      </button>
                    );
                  })}
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customAppInput}
                    onChange={(e) => setCustomAppInput(e.target.value)}
                    placeholder="Özel Android paket adı (örn. com.sirket.erp)"
                    className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={addCustomApp}
                    className="min-h-[44px] px-4 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium whitespace-nowrap"
                  >
                    Ekle
                  </button>
                </div>

                {draft.autoTriggerApps.some(
                  (pkg) => !PRESET_ANDROID_APPS.some((p) => p.packageName === pkg),
                ) && (
                  <div className="space-y-1.5">
                    <p className="text-xs text-slate-500">Özel Eklenen Uygulamalar:</p>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                      {draft.autoTriggerApps
                        .filter((pkg) => !PRESET_ANDROID_APPS.some((p) => p.packageName === pkg))
                        .map((pkg) => (
                          <div key={pkg} className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono text-slate-800 dark:text-slate-200 truncate">{pkg}</span>
                            <button
                              type="button"
                              onClick={() => togglePresetApp(pkg)}
                              className="text-red-600 hover:underline shrink-0"
                            >
                              Kaldır
                            </button>
                          </div>
                        ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Section 4: Trusted Network Bypass (Wi-Fi SSIDs) */}
          <div className="pt-5 border-t border-slate-100 dark:border-slate-800 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                4. Güvenilen Ağlarda VPN Pas Geçme ({draft.bypassNetworks.length}/10)
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Bu Wi-Fi ağlarına bağlıyken VPN otomatik açılmaz ve açık bağlantı pas geçilir (örn. ofis Wi-Fi).
              </p>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                maxLength={64}
                value={ssidInput}
                onChange={(e) => setSsidInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addBypassNetwork();
                  }
                }}
                placeholder="Wi-Fi SSID adı (örn. Sirket-WiFi-5G)"
                className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={addBypassNetwork}
                className="min-h-[44px] px-4 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium whitespace-nowrap"
              >
                Ağ Ekle
              </button>
            </div>

            {draft.bypassNetworks.length > 0 && (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                {draft.bypassNetworks.map((ssid) => (
                  <div key={ssid} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <Wifi className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{ssid}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeBypassNetwork(ssid)}
                      className="text-slate-500 hover:text-red-600 shrink-0"
                    >
                      Kaldır
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                Notlar (Opsiyonel)
              </label>
              <textarea
                rows={2}
                maxLength={300}
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                placeholder="Alt ağ bilgisi, IT destek notu..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          {/* Sticky Bottom Action Bar */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Vazgeç
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[#D92D20] text-white text-sm font-medium hover:bg-[#B42318] transition-colors disabled:opacity-60"
            >
              {saving ? 'Kaydediliyor...' : initialProfile ? 'Değişiklikleri Kaydet' : 'Profili Kaydet'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
