import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import ProfileStepOne from "./profile/ProfileStepOne";
import ProfileStepTwo from "./profile/ProfileStepTwo";
import ProfileStepThree from "./profile/ProfileStepThree";
import { initialProfile, playerStrengths, playingStyles } from "./profile/profileOptions";
import { GO_API_BASE } from "../services/apiBase";
import { lookupPreRegisteredPlayer } from "../services/authSession";

const API_URL = GO_API_BASE;
const inputClass = "w-full rounded-xl border border-slate-700 bg-slate-950/60 px-4 py-3 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-400/20";
const positionCategories = {
  GK: "Goalkeeper",
  LB: "Defender",
  CB: "Defender",
  RB: "Defender",
  LWB: "Defender",
  RWB: "Defender",
  CDM: "Midfielder",
  CM: "Midfielder",
  CAM: "Midfielder",
  LM: "Midfielder",
  RM: "Midfielder",
  LW: "Forward",
  RW: "Forward",
  SS: "Forward",
  CF: "Forward",
  ST: "Forward",
};

function PlayerProfileSetup({ onComplete }) {
  const { getToken } = useAuth();
  const [step, setStep] = useState(1);
  const [profile, setProfile] = useState(initialProfile);
  const [photo, setPhoto] = useState(null);
  const [photoPreview, setPhotoPreview] = useState("");
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState("");
  const [claimUuid, setClaimUuid] = useState("");
  const [claimedPlayer, setClaimedPlayer] = useState(null);
  const [claimLoading, setClaimLoading] = useState(false);
  const [claimError, setClaimError] = useState("");

  useEffect(() => () => photoPreview && URL.revokeObjectURL(photoPreview), [photoPreview]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = await getToken();
        if (!token) throw new Error("Your session has expired. Please sign in again.");
        const response = await fetch(`${API_URL}/api/users/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) {
          throw new Error(await errorMessage(response, "Your player identity could not be loaded."));
        }
        const identity = await response.json();
        if (cancelled) return;
        const detail = String(identity.position || "").toUpperCase();
        setProfile((current) => ({
          ...current,
          fullName: current.fullName.trim() ? current.fullName : identity.displayName || current.fullName,
          primaryPosition: current.positionDetail ? current.primaryPosition : positionCategories[detail] || (
            ["Forward", "Midfielder", "Defender", "Goalkeeper"].includes(identity.position)
              ? identity.position
              : current.primaryPosition
          ),
          positionDetail: current.positionDetail || (positionCategories[detail] ? detail : ""),
        }));
      } catch (error) {
        if (!cancelled) setServerError(`Your coach-created player details could not be loaded: ${error.message}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getToken]);

  const update = (key, value) => {
    setProfile((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: "" }));
  };
  const toggle = (key, value) => update(key, profile[key].includes(value) ? profile[key].filter((item) => item !== value) : [...profile[key], value]);
  const checkClaimUuid = async () => {
    const normalizedUuid = claimUuid.trim().toUpperCase();
    if (!normalizedUuid) {
      setClaimError("Enter the ELE UUID your coach gave you.");
      return;
    }
    setClaimLoading(true);
    setClaimError("");
    setClaimedPlayer(null);
    try {
      const player = await lookupPreRegisteredPlayer(normalizedUuid);
      setClaimedPlayer(player);
      setClaimUuid(normalizedUuid);
      const detail = String(player.position || "").toUpperCase();
      setProfile((current) => ({
        ...current,
        fullName: player.displayName || current.fullName,
        primaryPosition: positionCategories[detail] || current.primaryPosition,
        positionDetail: positionCategories[detail] ? detail : current.positionDetail,
      }));
    } catch (error) {
      setClaimError(error.message);
    } finally {
      setClaimLoading(false);
    }
  };
  const validate = () => {
    const nextErrors = {};
    if (step === 1) {
      if (claimUuid.trim() && claimedPlayer?.playerUuid !== claimUuid.trim().toUpperCase()) {
        nextErrors.playerUuid = "Check your coach-issued ELE UUID before continuing.";
      }
      if (profile.fullName.trim().length < 2 || profile.fullName.trim().length > 80) nextErrors.fullName = "Enter a name between 2 and 80 characters.";
      if (!profile.city.trim() || profile.city.trim().length > 80) nextErrors.city = "Enter your city (maximum 80 characters).";
      if (profile.dateOfBirth) {
        const dob = new Date(profile.dateOfBirth);
        const today = new Date();
        let age = today.getFullYear() - dob.getFullYear();
        if (today.getMonth() < dob.getMonth() || (today.getMonth() === dob.getMonth() && today.getDate() < dob.getDate())) age -= 1;
        if (age < 18 && (!profile.guardianConsent || profile.guardianName.trim().length < 2 || profile.guardianPhone.trim().length < 7)) {
          nextErrors.guardianConsent = "Guardian consent and details are required for users under 18.";
        }
      }
    }
    if (step === 2 && !profile.primaryPosition) nextErrors.primaryPosition = "Choose your primary position.";
    if (step === 3) {
      if (profile.bio.length > 200) nextErrors.bio = "Keep your short bio under 200 characters.";
      if (profile.ambitions.length > 320) nextErrors.ambitions = "Keep your ambitions under 320 characters.";
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const selectPhoto = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return setServerError("Choose an image smaller than 5 MB.");
    setPhoto(file);
    setPhotoPreview(URL.createObjectURL(file));
    setServerError("");
  };

  const save = async () => {
    if (!validate()) return;
    setSaving(true);
    setServerError("");
    try {
      const token = await getToken();
      if (!token) throw new Error("Your session has expired. Please sign in again.");
      let avatar = { key: profile.avatarKey, url: "" };
      if (photo) {
        const formData = new FormData();
        formData.append("avatar", photo);
        const uploadResponse = await fetch(`${API_URL}/api/player/avatar`, { method: "POST", headers: { Authorization: "Bearer " + token }, body: formData });
        if (!uploadResponse.ok) throw new Error(await errorMessage(uploadResponse, "We could not upload your photo."));
        avatar = await uploadResponse.json();
      }
      const nextProfile = {
        fullName: profile.fullName,
        nickname: profile.nickname,
        dateOfBirth: profile.dateOfBirth,
        phoneNumber: profile.phoneNumber,
        guardianName: profile.guardianName,
        guardianPhone: profile.guardianPhone,
        guardianConsent: profile.guardianConsent,
        ageGroup: profile.ageGroup,
        country: profile.country,
        city: profile.city,
        gender: profile.gender,
        primaryPosition: profile.primaryPosition,
        positionDetail: profile.positionDetail,
        preferredFoot: profile.preferredFoot,
        playingLevel: profile.playingLevel,
        yearsPlaying: profile.yearsPlaying,
        bio: profile.bio,
        playingStyle: profile.playingStyle,
        strengths: profile.strengths,
        ambitions: profile.ambitions,
        languages: profile.languages,
        avatarKey: avatar.key,
        ...(claimedPlayer ? { playerUuid: claimedPlayer.playerUuid } : {}),
      };
      const response = await fetch(`${API_URL}/api/player/profile`, { method: "PUT", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(nextProfile) });
      if (!response.ok) throw new Error(await errorMessage(response, "We could not save your profile."));
      
      onComplete({ ...profile, avatarKey: avatar.key, avatarUrl: avatar.url || photoPreview });
    } catch (error) {
      setServerError(error.message);
    } finally {
      setSaving(false);
    }
  };

  const progress = useMemo(() => (step / 3) * 100, [step]);
  const stepProps = {
    profile,
    errors,
    inputClass,
    onChange: update,
    claimUuid,
    claimedPlayer,
    claimLoading,
    claimError,
    onClaimUuidChange: (value) => {
      setClaimUuid(value);
      setClaimedPlayer(null);
      setClaimError("");
      setErrors((current) => ({ ...current, playerUuid: "" }));
    },
    onLookupClaimUuid: checkClaimUuid,
  };

  return <main className="min-h-screen bg-[#061a2b] px-4 py-8 text-white sm:px-8"><section className="mx-auto max-w-3xl"><div className="mb-8 flex items-center justify-between"><div><p className="text-sm font-bold uppercase tracking-[0.2em] text-emerald-400">ELEVN</p><h1 className="mt-2 text-3xl font-bold sm:text-4xl">Build your player profile</h1><p className="mt-2 text-slate-400">Help coaches discover what makes you unique.</p></div><span className="rounded-full border border-slate-700 px-3 py-1 text-xs text-slate-400">Step {step} of 3</span></div><div className="mb-6 h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${progress}%` }} /></div><div className="rounded-3xl border border-slate-700 bg-[#0b2439] p-5 shadow-2xl sm:p-8">{step === 1 && <ProfileStepOne {...stepProps} onPhotoChange={selectPhoto} photoPreview={photoPreview || profile.avatarUrl} />}{step === 2 && <ProfileStepTwo {...stepProps} />}{step === 3 && <ProfileStepThree {...stepProps} styles={playingStyles} strengths={playerStrengths} onToggle={toggle} />}{serverError && <p className="mt-5 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">{serverError}</p>}<div className="mt-8 flex justify-between gap-3"><button type="button" onClick={() => setStep((current) => Math.max(1, current - 1))} disabled={step === 1 || saving} className="rounded-xl border border-slate-700 px-5 py-3 text-sm font-semibold text-slate-300 transition hover:border-slate-500 disabled:invisible">Back</button>{step < 3 ? <button type="button" onClick={() => validate() && setStep((current) => current + 1)} className="rounded-xl bg-emerald-400 px-6 py-3 text-sm font-bold text-slate-950 transition hover:bg-emerald-300">Next: Continue</button> : <button type="button" onClick={save} disabled={saving} className="rounded-xl bg-emerald-400 px-6 py-3 text-sm font-bold text-slate-950 transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-60">{saving ? "Saving..." : "Complete setup"}</button>}</div></div></section></main>;
}

async function errorMessage(response, fallback) {
  const message = await response.text();
  return message || fallback;
}

export default PlayerProfileSetup;
