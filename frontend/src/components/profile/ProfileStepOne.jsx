import ProfileField from "./ProfileField";
import ProfilePhotoPicker from "./ProfilePhotoPicker";

function ProfileStepOne({
  profile,
  errors,
  inputClass,
  onChange,
  onPhotoChange,
  photoPreview,
  claimUuid,
  claimedPlayer,
  claimLoading,
  claimError,
  onClaimUuidChange,
  onLookupClaimUuid,
}) {
  return (
    <div className="space-y-5">
      <div><h2 className="text-2xl font-bold">Let&apos;s get to know you</h2><p className="mt-1 text-sm text-slate-400">Add your basic details so teams know who you are.</p></div>
      <ProfilePhotoPicker preview={photoPreview} onChange={onPhotoChange} />
      <div className="rounded-2xl border border-sky-400/20 bg-sky-400/5 p-4">
        <label htmlFor="coach-player-uuid" className="mb-2 block text-sm font-medium text-slate-200">
          Coach-issued ELE UUID (optional)
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id="coach-player-uuid"
            className={inputClass}
            value={claimUuid}
            onChange={(event) => onClaimUuidChange(event.target.value)}
            maxLength={35}
            placeholder="ELE followed by 32 characters"
            autoComplete="off"
            spellCheck="false"
            aria-invalid={Boolean(errors.playerUuid)}
            aria-describedby={errors.playerUuid ? "coach-player-uuid-error" : undefined}
          />
          <button
            type="button"
            onClick={onLookupClaimUuid}
            disabled={claimLoading || !claimUuid.trim()}
            className="shrink-0 rounded-xl border border-sky-300/30 px-4 py-3 text-sm font-semibold text-sky-200 transition hover:bg-sky-300/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {claimLoading ? "Checking..." : "Check UUID"}
          </button>
        </div>
        {errors.playerUuid && <p id="coach-player-uuid-error" className="mt-1 text-xs text-red-300">{errors.playerUuid}</p>}
        <p className="mt-2 text-xs leading-relaxed text-slate-400">
          Have a UUID from your coach? Enter it to join their squad and connect your existing stats. No code? Leave this blank and continue with your own player account.
        </p>
        {claimError && <p role="alert" className="mt-2 text-sm text-red-300">{claimError}</p>}
        {claimedPlayer && (
          <div className="mt-3 rounded-xl border border-emerald-400/30 bg-emerald-400/10 p-3 text-sm text-emerald-100">
            <p className="font-semibold">Player found: {claimedPlayer.displayName}</p>
            <p className="mt-1 text-emerald-100/80">
              {claimedPlayer.position || "Position not set"} · {claimedPlayer.squadName}
            </p>
            <p className="mt-1 text-xs text-emerald-100/70">Your squad membership and coach-entered stats will be connected when you complete onboarding.</p>
          </div>
        )}
      </div>
      <ProfileField label="Full name" error={errors.fullName}><input className={inputClass} value={profile.fullName} onChange={(event) => onChange("fullName", event.target.value)} maxLength={80} placeholder="Alex Johnson" /></ProfileField>
      <ProfileField label="Nickname (optional)"><input className={inputClass} value={profile.nickname} onChange={(event) => onChange("nickname", event.target.value)} maxLength={40} placeholder="Alex" /></ProfileField>
      <div className="grid gap-5 sm:grid-cols-2">
        <ProfileField label="Date of birth"><input type="date" className={inputClass} value={profile.dateOfBirth} onChange={(event) => onChange("dateOfBirth", event.target.value)} /></ProfileField>
        <ProfileField label="Phone number"><input type="tel" className={inputClass} value={profile.phoneNumber} onChange={(event) => onChange("phoneNumber", event.target.value)} maxLength={30} placeholder="+234 800 000 0000" /></ProfileField>
      </div>
      {profile.dateOfBirth && (new Date().getFullYear() - new Date(profile.dateOfBirth).getFullYear()) < 18 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
          <p className="mb-3 text-sm font-semibold text-amber-200">Guardian/parent details required for users under 18</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <ProfileField label="Guardian full name"><input className={inputClass} value={profile.guardianName} onChange={(event) => onChange("guardianName", event.target.value)} maxLength={80} /></ProfileField>
            <ProfileField label="Guardian phone number"><input type="tel" className={inputClass} value={profile.guardianPhone} onChange={(event) => onChange("guardianPhone", event.target.value)} maxLength={30} /></ProfileField>
          </div>
          <label className="mt-3 flex items-start gap-2 text-sm text-slate-200"><input type="checkbox" checked={profile.guardianConsent} onChange={(event) => onChange("guardianConsent", event.target.checked)} /> <span>I confirm that my parent or guardian has approved ELEVN account use.</span></label>
        </div>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        <ProfileField label="Age group"><select className={inputClass} value={profile.ageGroup} onChange={(event) => onChange("ageGroup", event.target.value)}><option>Under 15</option><option>15-17</option><option>18-21</option><option>22+</option></select></ProfileField>
        <ProfileField label="Gender"><select className={inputClass} value={profile.gender} onChange={(event) => onChange("gender", event.target.value)}><option>Male</option><option>Female</option><option>Prefer not to say</option></select></ProfileField>
        <ProfileField label="Country"><input className={inputClass} value={profile.country} onChange={(event) => onChange("country", event.target.value)} maxLength={60} /></ProfileField>
        <ProfileField label="City / state" error={errors.city}><input className={inputClass} value={profile.city} onChange={(event) => onChange("city", event.target.value)} maxLength={80} placeholder="Lagos" /></ProfileField>
      </div>
    </div>
  );
}

export default ProfileStepOne;
