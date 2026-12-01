import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  useAuth,
  useClerk,
  useSignIn,
  useSignUp,
  useUser,
} from "@clerk/clerk-react";
import herofootball from "../assets/football-hero.png";
import coach from "../assets/coach-icon.png";
import player from "../assets/player-icon.png";
import googleIcon from "../assets/google.svg";
import {
  getAuthSessionState,
  lookupPreRegisteredPlayer,
  syncAuthSession,
} from "../services/authSession";

const inputClass = "mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none transition focus:border-green-500 focus:ring-1 focus:ring-green-500";
const roleValue = (role) => role.toUpperCase();
const roleLabel = (role) => role === "COACH" ? "Coach" : "Player";

function friendlyClerkError(value, fallback) {
  const firstError = value.errors?.[0];
  const message = firstError?.longMessage || firstError?.message;
  return message || fallback;
}

function incompleteSignUpMessage(signUpState) {
  const missingFields = Array.isArray(signUpState?.missingFields)
    ? signUpState.missingFields
    : [];
  const formattedFields = missingFields
    .map((field) => field.replace(/([A-Z])/g, " $1").replace(/[_-]/g, " "))
    .join(", ");
  const requirement = formattedFields
    ? ` Clerk still requires: ${formattedFields}.`
    : "";
  return `Your email is verified, but Clerk has not finished creating your account.${requirement} This app's sign-up form collects only email and password, so other required fields must be made optional in Clerk's sign-up settings.`;
}

function isDuplicateEmail(value) {
  return value.errors?.some((item) => item.code === "form_identifier_exists");
}

function maskedEmail(value) {
  const [name, domain] = (value || "").split("@");
  if (!name || !domain) return "your email address";
  return `${name.slice(0, 1)}${"*".repeat(Math.max(2, name.length - 1))}@${domain}`;
}

function CoachRegister() {
  const navigate = useNavigate();
  const { getToken } = useAuth();
  const { signOut } = useClerk();
  const { isLoaded: signInLoaded, signIn, setActive: setSignInActive } = useSignIn();
  const { isLoaded: signUpLoaded, signUp, setActive: setSignUpActive } = useSignUp();
  const { isLoaded: userLoaded, isSignedIn, user } = useUser();
  const [mode, setMode] = useState("signin");
  const [userType, setUserType] = useState(() => sessionStorage.getItem("elevn_google_role") || "coach");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [playerUuid, setPlayerUuid] = useState("");
  const [playerPreview, setPlayerPreview] = useState(null);
  const [playerUuidError, setPlayerUuidError] = useState("");
  const [checkingPlayerUuid, setCheckingPlayerUuid] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [verificationPending, setVerificationPending] = useState(false);
  const [deviceVerification, setDeviceVerification] = useState(false);
  const [resetPending, setResetPending] = useState(false);
  const [resetEmailAddressId, setResetEmailAddressId] = useState("");
  const [resendSeconds, setResendSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [roleMismatch, setRoleMismatch] = useState(
    () => sessionStorage.getItem("elevn_role_mismatch") || "",
  );
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [authRetry, setAuthRetry] = useState(0);
  const handledUserId = useRef("");
  const isReady = signInLoaded && signUpLoaded;
  const clerkUserId = user?.id;

  const clearMessages = useCallback(() => {
    setError("");
    setStatus("");
    setRoleMismatch("");
    sessionStorage.removeItem("elevn_role_mismatch");
  }, []);

  const startResendTimer = () => setResendSeconds(30);

  useEffect(() => {
    if (resendSeconds <= 0) return undefined;
    const timer = window.setTimeout(
      () => setResendSeconds((seconds) => Math.max(0, seconds - 1)),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [resendSeconds]);

  useEffect(() => {
    if (!userLoaded || !isSignedIn || !clerkUserId || handledUserId.current === clerkUserId) return;
    handledUserId.current = clerkUserId;
    let active = true;

    async function synchronizeSignedInUser() {
      setBusy(true);
      clearMessages();
      try {
        const token = await getToken();
        const expectedRole = sessionStorage.getItem("elevn_auth_requested_role") || "";
        const playerUuid = sessionStorage.getItem("elevn_auth_player_uuid") || "";
        let session;
        try {
          session = await getAuthSessionState(token);
        } catch (sessionError) {
          if (sessionError.status !== 409) throw sessionError;
          session = await syncAuthSession(token, {
            requestedRole: expectedRole,
            playerUuid,
          });
        }
        if (expectedRole && session.role !== expectedRole) {
          sessionStorage.removeItem("elevn_auth_requested_role");
          sessionStorage.removeItem("elevn_auth_player_uuid");
          handledUserId.current = "";
          if (active) {
            const message = `This email is registered as a ${roleLabel(session.role)} account and cannot be used to sign in as a ${roleLabel(expectedRole)}.`;
            sessionStorage.setItem("elevn_role_mismatch", message);
            setRoleMismatch(message);
          }
          await signOut({ redirectUrl: "/account" });
          return;
        }
        sessionStorage.removeItem("elevn_auth_requested_role");
        sessionStorage.removeItem("elevn_auth_player_uuid");
        sessionStorage.removeItem("elevn_google_role");
        if (active) navigate(session.redirect_to, { replace: true });
      } catch (syncError) {
        handledUserId.current = "";
        if (active) {
          setError(syncError.message || "Your account could not be synchronized. Please try again.");
        }
      } finally {
        if (active) setBusy(false);
      }
    }

    synchronizeSignedInUser();
    return () => {
      active = false;
      if (handledUserId.current === clerkUserId) handledUserId.current = "";
    };
  }, [authRetry, clearMessages, clerkUserId, getToken, isSignedIn, navigate, signOut, userLoaded]);

  const handleSignIn = async (event) => {
    event.preventDefault();
    clearMessages();
    if (!email.trim()) {
      setError("Enter your email address.");
      return;
    }
    sessionStorage.setItem("elevn_auth_requested_role", roleValue(userType));
    setBusy(true);
    try {
      const result = await signIn.create({ identifier: email.trim(), password });
      if (result.status === "complete") {
        await setSignInActive({ session: result.createdSessionId });
      } else if (result.status === "needs_second_factor" || result.status === "needs_client_trust") {
        await signIn.prepareSecondFactor({ strategy: "email_code" });
        setDeviceVerification(true);
        setVerificationCode("");
        startResendTimer();
        setStatus(`New device detected. Enter the 6-digit verification code sent to ${maskedEmail(email)}.`);
      } else {
        setError("Your sign-in needs another step that is not available here. Contact support.");
      }
    } catch (signInError) {
      sessionStorage.removeItem("elevn_auth_requested_role");
      setError(friendlyClerkError(signInError, "Unable to sign in. Check your email and password."));
    } finally {
      setBusy(false);
    }
  };

  const handleSignUp = async (event) => {
    event.preventDefault();
    clearMessages();
    sessionStorage.setItem("elevn_auth_requested_role", roleValue(userType));
    sessionStorage.removeItem("elevn_auth_player_uuid");
    setBusy(true);
    try {
      let unsafeMetadata = { requestedRole: roleValue(userType) };
      if (userType === "player" && playerUuid.trim()) {
        setCheckingPlayerUuid(true);
        const preRegistered = await lookupPreRegisteredPlayer(playerUuid.trim().toUpperCase());
        setPlayerPreview(preRegistered);
        setPlayerUuidError("");
        sessionStorage.setItem("elevn_auth_player_uuid", preRegistered.playerUuid);
        unsafeMetadata = { ...unsafeMetadata, playerUuid: preRegistered.playerUuid };
      }
      await signUp.create({
        emailAddress: email.trim(),
        password,
        unsafeMetadata,
      });
      await signUp.prepareEmailAddressVerification({ strategy: "email_code" });
      setVerificationPending(true);
      setVerificationCode("");
      startResendTimer();
      setStatus("Check your email for the verification code.");
    } catch (signUpError) {
      sessionStorage.removeItem("elevn_auth_requested_role");
      sessionStorage.removeItem("elevn_auth_player_uuid");
      if (userType === "player" && playerUuid.trim() && !playerPreview) {
        setPlayerUuidError(signUpError.message);
      }
      setError(isDuplicateEmail(signUpError)
        ? "An account with this email already exists. Please sign in or use a different email."
        : signUpError.message?.startsWith("That ELE UUID") ||
          signUpError.message?.startsWith("Could not reach the account service")
          ? signUpError.message
          : friendlyClerkError(signUpError, "Unable to create your account."));
    } finally {
      setCheckingPlayerUuid(false);
      setBusy(false);
    }
  };

  const handleCheckPlayerUuid = async () => {
    const value = playerUuid.trim().toUpperCase();
    setPlayerUuidError("");
    setPlayerPreview(null);
    if (!value) {
      setPlayerUuidError("Enter the ELE UUID your coach gave you.");
      return;
    }
    setCheckingPlayerUuid(true);
    try {
      const preRegistered = await lookupPreRegisteredPlayer(value);
      setPlayerPreview(preRegistered);
    } catch (lookupError) {
      setPlayerUuidError(lookupError.message);
    } finally {
      setCheckingPlayerUuid(false);
    }
  };

  const verifyEmail = async (event) => {
    event.preventDefault();
    clearMessages();
    setBusy(true);
    try {
      const result = await signUp.attemptEmailAddressVerification({ code: verificationCode.trim() });
      if (result.status === "complete") {
        await setSignUpActive({ session: result.createdSessionId });
      } else if (result.status === "missing_requirements" ||
        result.emailAddressVerification?.status === "verified") {
        setError(incompleteSignUpMessage(result));
      } else {
        setError("Clerk accepted the email code but did not complete account creation. Check the required sign-up fields in Clerk settings.");
      }
    } catch (verificationError) {
      const emailVerified = signUp.status === "missing_requirements" ||
        signUp.emailAddressVerification?.status === "verified";
      setError(emailVerified
        ? incompleteSignUpMessage(signUp)
        : friendlyClerkError(verificationError, "That verification code is not valid."));
    } finally {
      setBusy(false);
    }
  };

  const handleForgotPassword = async () => {
    clearMessages();
    if (!email.trim()) {
      setError("Enter your email address to reset your password.");
      return;
    }
    setBusy(true);
    try {
      sessionStorage.setItem("elevn_auth_requested_role", roleValue(userType));
      const result = await signIn.create({
        strategy: "reset_password_email_code",
        identifier: email.trim(),
      });
      const emailFactor = result.supportedFirstFactors?.find(
        (factor) => factor.strategy === "reset_password_email_code",
      );
      setResetEmailAddressId(emailFactor?.emailAddressId || "");
      setResetPending(true);
      setVerificationCode("");
      setNewPassword("");
      setConfirmPassword("");
      startResendTimer();
      setStatus("Enter the 6-digit code sent to your email and choose a new password.");
    } catch (resetError) {
      sessionStorage.removeItem("elevn_auth_requested_role");
      setError(friendlyClerkError(resetError, "Unable to start password recovery."));
    } finally {
      setBusy(false);
    }
  };

  const resendCode = async () => {
    clearMessages();
    setBusy(true);
    try {
      if (resetPending && resetEmailAddressId) {
        await signIn.prepareFirstFactor({
          strategy: "reset_password_email_code",
          emailAddressId: resetEmailAddressId,
        });
      } else if (resetPending) {
        await signIn.create({
          strategy: "reset_password_email_code",
          identifier: email.trim(),
        });
      } else if (deviceVerification) {
        await signIn.prepareSecondFactor({ strategy: "email_code" });
      } else {
        await signUp.prepareEmailAddressVerification({ strategy: "email_code" });
      }
      setVerificationCode("");
      startResendTimer();
      setStatus(resetPending || deviceVerification
        ? "A new verification code has been sent."
        : "A new code was sent. Use the latest email; previous codes will not work.");
    } catch (resendError) {
      setError(friendlyClerkError(resendError, "Unable to resend the verification code."));
    } finally {
      setBusy(false);
    }
  };

  const completePasswordReset = async (event) => {
    event.preventDefault();
    clearMessages();
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const result = await signIn.attemptFirstFactor({
        strategy: "reset_password_email_code",
        code: verificationCode.trim(),
        password: newPassword,
      });
      if (result.status === "complete") {
        await setSignInActive({ session: result.createdSessionId });
      } else {
        setError("Password reset could not be completed. Check the code and try again.");
      }
    } catch (resetError) {
      setError(friendlyClerkError(resetError, "Unable to reset your password."));
    } finally {
      setBusy(false);
    }
  };

  const completeDeviceVerification = async (event) => {
    event.preventDefault();
    clearMessages();
    setBusy(true);
    try {
      const result = await signIn.attemptSecondFactor({
        strategy: "email_code",
        code: verificationCode.trim(),
      });
      if (result.status === "complete") {
        await setSignInActive({ session: result.createdSessionId });
      } else {
        setError("Device verification could not be completed. Check the code and try again.");
      }
    } catch (verificationError) {
      setError(friendlyClerkError(verificationError, "That verification code is not valid."));
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    clearMessages();
    const requestedRole = roleValue(userType);
    sessionStorage.setItem("elevn_auth_requested_role", requestedRole);
    sessionStorage.removeItem("elevn_auth_player_uuid");
    setBusy(true);
    try {
      if (mode === "signin") {
        await signIn.authenticateWithRedirect({
          strategy: "oauth_google",
          redirectUrl: "/sso-callback",
          redirectUrlComplete: "/account",
          oidcPrompt: "select_account",
        });
      } else {
        let unsafeMetadata = { requestedRole };
        if (userType === "player" && playerUuid.trim()) {
          setCheckingPlayerUuid(true);
          const preRegistered = await lookupPreRegisteredPlayer(playerUuid.trim().toUpperCase());
          setPlayerPreview(preRegistered);
          setPlayerUuidError("");
          sessionStorage.setItem("elevn_auth_player_uuid", preRegistered.playerUuid);
          unsafeMetadata = { ...unsafeMetadata, playerUuid: preRegistered.playerUuid };
        }
        await signUp.authenticateWithRedirect({
          strategy: "oauth_google",
          redirectUrl: "/sso-callback",
          redirectUrlComplete: "/account",
          unsafeMetadata,
        });
      }
    } catch (googleError) {
      sessionStorage.removeItem("elevn_auth_requested_role");
      sessionStorage.removeItem("elevn_auth_player_uuid");
      if (userType === "player" && playerUuid.trim() && !playerPreview) {
        setPlayerUuidError(googleError.message);
      }
      setError(friendlyClerkError(googleError, "Unable to continue with Google."));
      setBusy(false);
    } finally {
      setCheckingPlayerUuid(false);
    }
  };

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setVerificationPending(false);
    setDeviceVerification(false);
    setResetPending(false);
    setVerificationCode("");
    clearMessages();
  };

  const busyLabel = busy ? "Please wait..." : "";

  if (isSignedIn) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-white">
        <section className="w-full max-w-md space-y-4 rounded-2xl border border-slate-700 bg-slate-900 p-6 text-center">
          <h1 className="text-xl font-bold">You&apos;re already signed in</h1>
          <p className="text-sm text-slate-300" role={error ? "alert" : "status"}>
            {error || (busy ? "Connecting your account..." : "Checking your account...")}
          </p>
          {error && (
            <button
              type="button"
              onClick={() => {
                setError("");
                setAuthRetry((count) => count + 1);
              }}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950"
            >
              Retry account sync
            </button>
          )}
          <button
            type="button"
            onClick={() => signOut({ redirectUrl: "/" })}
            className="block w-full text-sm text-slate-300 underline"
          >
            Sign out
          </button>
        </section>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-cover bg-center bg-no-repeat md:flex md:flex-row" style={{ backgroundImage: `linear-gradient(rgba(0,0,0,0.45), rgba(0,0,0,0.45)), url(${herofootball})` }}>
      <div className="flex min-h-[38vh] w-full flex-col items-center justify-center px-5 py-8 text-center text-white md:min-h-screen md:w-1/2 md:items-start md:px-10 md:py-10 md:text-left">
        <div className="mb-7 md:mb-10"><h2 className="text-3xl font-bold"><span className="text-white">EL</span><span className="text-green-500">EVN</span></h2></div>
        <h1 className="max-w-lg text-2xl font-bold leading-tight sm:text-3xl md:text-4xl">Unleash Your Potential.<br />Join the elite network of players and coaches.</h1>
      </div>
      <div className="flex w-full min-w-0 flex-col justify-center px-4 pb-6 sm:px-6 md:min-h-screen md:w-1/2 md:px-10 md:py-10">
        <div className="mx-auto w-full max-w-xl rounded-3xl bg-white p-4 shadow-xl sm:p-6 md:p-8">
          <div className="flex w-full gap-2 rounded-full border border-gray-300 bg-gray-100 p-1">
            {[["signin", "Sign In"], ["signup", "Sign Up"]].map(([value, label]) => (
              <button key={value} type="button" onClick={() => switchMode(value)} className={`flex-1 rounded-full p-3 text-center text-sm font-medium ${mode === value ? "border border-gray-400 bg-gray-300 text-gray-900" : "border border-transparent bg-white text-gray-600"}`}>{label}</button>
            ))}
          </div>
          <div className="mt-4 flex w-full gap-3">
            {[["coach", coach, "Coach", "Manage your team"], ["player", player, "Player", "Track your stats"]].map(([type, image, title, description]) => (
              <button key={type} type="button" onClick={() => { setUserType(type); setRoleMismatch(""); sessionStorage.removeItem("elevn_role_mismatch"); }} aria-pressed={userType === type} className={`flex-1 min-w-0 rounded-2xl border-2 p-3 text-center sm:p-4 ${userType === type ? "border-green-500 bg-green-50" : "border-gray-200 bg-white"}`}>
                <img src={image} alt={title} className="mx-auto h-16 w-16 object-contain" />
                <h3 className="text-base font-semibold text-gray-800">{title}</h3>
                <p className="mt-1 text-xs text-gray-500">{description}</p>
              </button>
            ))}
          </div>
          {roleMismatch && <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800" role="alert">{roleMismatch}</p>}
          {deviceVerification ? (
            <form onSubmit={completeDeviceVerification} className="mt-4">
              <p className="mb-3 text-sm text-gray-700" role="status">{status || `New device detected. Enter the 6-digit verification code sent to ${maskedEmail(email)}.`}</p>
              <label htmlFor="deviceCode" className="text-sm font-medium text-gray-700">Verification code</label>
              <input id="deviceCode" inputMode="numeric" autoComplete="one-time-code" value={verificationCode} onChange={(event) => setVerificationCode(event.target.value)} className={inputClass} placeholder="Enter the 6-digit code" required />
              <button type="submit" disabled={!isReady || busy} className="mt-5 w-full rounded-full bg-green-600 py-3 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-60">{busy ? busyLabel : "Verify new device"}</button>
              <button type="button" onClick={resendCode} disabled={busy || resendSeconds > 0} className="mt-3 w-full text-sm font-semibold text-green-700 disabled:text-gray-400">{resendSeconds > 0 ? `Resend code in ${resendSeconds}s` : "Resend Code"}</button>
            </form>
          ) : resetPending ? (
            <form onSubmit={completePasswordReset} className="mt-4">
              <h2 className="text-lg font-semibold text-gray-900">Reset Password</h2>
              <p className="mb-3 mt-1 text-sm text-gray-600">Enter the 6-digit verification code sent to {maskedEmail(email)}.</p>
              <label htmlFor="resetCode" className="text-sm font-medium text-gray-700">Verification code</label>
              <input id="resetCode" inputMode="numeric" autoComplete="one-time-code" value={verificationCode} onChange={(event) => setVerificationCode(event.target.value)} className={inputClass} placeholder="Enter the 6-digit code" required />
              <label htmlFor="newPassword" className="mt-3 block text-sm font-medium text-gray-700">New Password</label>
              <input id="newPassword" type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} className={inputClass} required />
              <label htmlFor="confirmPassword" className="mt-3 block text-sm font-medium text-gray-700">Confirm Password</label>
              <input id="confirmPassword" type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className={inputClass} required />
              {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}
              {status && <p className="mt-3 text-sm text-green-700" role="status">{status}</p>}
              <button type="submit" disabled={!isReady || busy} className="mt-5 w-full rounded-full bg-green-600 py-3 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-60">{busy ? busyLabel : "Set New Password"}</button>
              <button type="button" onClick={resendCode} disabled={busy || resendSeconds > 0} className="mt-3 w-full text-sm font-semibold text-green-700 disabled:text-gray-400">{resendSeconds > 0 ? `Resend code in ${resendSeconds}s` : "Resend Code"}</button>
              <button type="button" onClick={() => { setResetPending(false); clearMessages(); }} className="mt-3 w-full text-sm font-semibold text-gray-600 underline">Back to Sign In</button>
            </form>
          ) : verificationPending ? (
            <form onSubmit={verifyEmail} className="mt-4">
              <p className="mb-3 text-sm text-green-700" role="status">{status}</p>
              <label htmlFor="verificationCode" className="text-sm font-medium text-gray-700">Email verification code</label>
              <input id="verificationCode" inputMode="numeric" autoComplete="one-time-code" value={verificationCode} onChange={(event) => setVerificationCode(event.target.value)} className={inputClass} placeholder="Enter the code from your email" required />
              {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}
              <button type="submit" disabled={!isReady || busy} className="mt-5 w-full rounded-full bg-green-600 py-3 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-60">{busy ? busyLabel : "Verify email and continue"}</button>
              <button type="button" onClick={resendCode} disabled={busy || resendSeconds > 0} className="mt-3 w-full text-sm font-semibold text-green-700 disabled:text-gray-400">{resendSeconds > 0 ? `Resend code in ${resendSeconds}s` : "Resend Code"}</button>
            </form>
          ) : (
            <form onSubmit={mode === "signin" ? handleSignIn : handleSignUp} className="mt-4">
              {mode === "signup" && userType === "player" && (
                <div className="mb-4 rounded-xl border border-green-200 bg-green-50 p-3">
                  <label htmlFor="signupPlayerUuid" className="text-sm font-medium text-gray-700">
                    ELE UUID from your coach <span className="font-normal text-gray-500">(optional)</span>
                  </label>
                  <p className="mt-1 text-xs text-gray-600">
                    Enter it to keep your coach-created squad place and stats on your account.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <input
                      id="signupPlayerUuid"
                      autoComplete="off"
                      value={playerUuid}
                      onChange={(event) => {
                        setPlayerUuid(event.target.value);
                        setPlayerPreview(null);
                        setPlayerUuidError("");
                      }}
                      className={`${inputClass} min-w-0 flex-1`}
                      placeholder="ELE followed by your UUID"
                    />
                    <button
                      type="button"
                      onClick={handleCheckPlayerUuid}
                      disabled={checkingPlayerUuid || busy}
                      className="rounded-lg border border-green-600 px-3 text-xs font-semibold text-green-700 disabled:opacity-60"
                    >
                      {checkingPlayerUuid ? "Checking..." : "Check"}
                    </button>
                  </div>
                  {playerPreview && (
                    <p className="mt-2 text-xs text-green-800" role="status">
                      Found {playerPreview.displayName} · {playerPreview.position} · {playerPreview.squadName}. You can edit your name after signup.
                    </p>
                  )}
                  {playerUuidError && <p className="mt-2 text-xs text-red-600" role="alert">{playerUuidError}</p>}
                </div>
              )}
              <label htmlFor="email" className="text-sm font-medium text-gray-700">Email Address</label>
              <input id="email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} className={inputClass} placeholder="Enter your email" required />
              <label htmlFor="password" className="mt-3 block text-sm font-medium text-gray-700">Password</label>
              <input id="password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} className={inputClass} autoComplete={mode === "signin" ? "current-password" : "new-password"} placeholder="Enter your password" required />
              {mode === "signin" && <button type="button" onClick={handleForgotPassword} disabled={busy} className="mt-2 text-sm font-semibold text-green-700 underline hover:text-green-800">Forgot Password?</button>}
              {error && <p className="mt-3 text-sm text-red-600" role="alert">{error}</p>}
              {status && <p className="mt-3 text-sm text-green-700" role="status">{status}</p>}
              <button type="submit" disabled={!isReady || busy} className="mt-5 w-full rounded-full bg-green-600 py-3 text-sm font-semibold text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-60">
                {busy ? busyLabel : mode === "signin" ? `Sign In as ${roleLabel(roleValue(userType))}` : "Create Account"}
              </button>
            </form>
          )}

          {!deviceVerification && !resetPending && !verificationPending && (
            <button type="button" onClick={handleGoogle} disabled={!isReady || busy} className="mt-3 flex w-full items-center justify-center gap-2 py-2 text-sm text-gray-700 hover:text-green-700 disabled:opacity-60">
              <img src={googleIcon} alt="" className="h-4 w-4" />Continue with Google
            </button>
          )}
          {!resetPending && <p className="mt-3 text-center text-sm text-gray-600">{mode === "signin" ? <>Don't have an account? <button type="button" onClick={() => switchMode("signup")} className="font-semibold text-green-700 underline">Sign Up</button></> : <>Already have an account? <button type="button" onClick={() => switchMode("signin")} className="font-semibold text-green-700 underline">Sign In</button></>}</p>}
          {mode === "signup" && !verificationPending && !resetPending && <p className="mt-4 text-center text-xs text-gray-600">By signing up, you agree to our <Link to="/terms" className="font-medium text-green-700 underline">Terms of Service</Link> and <Link to="/privacy" className="font-medium text-green-700 underline">Privacy Policy</Link>.</p>}
        </div>
      </div>
    </div>
  );
}

export default CoachRegister;
