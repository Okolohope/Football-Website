import { useEffect, useState } from "react";
import { useAuth } from "@clerk/clerk-react";
import { Navigate, useLocation } from "react-router-dom";
import { getAuthSessionState, syncAuthSession } from "../services/authSession";

const destinations = {
  PLAYER: { onboarding: "/player", home: "/feed" },
  COACH: { onboarding: "/coach/onboarding", home: "/coach/squad" },
};

function RequireRole({ role, onboardingOnly = false, children }) {
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const location = useLocation();
  const [session, setSession] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return undefined;
    let active = true;

    async function loadSession() {
      try {
        const token = await getToken();
        let result;
        try {
          result = await getAuthSessionState(token);
        } catch (sessionError) {
          if (sessionError.status !== 409) throw sessionError;
          result = await syncAuthSession(token, {
            requestedRole: sessionStorage.getItem("elevn_auth_requested_role") || role,
            playerUuid: sessionStorage.getItem("elevn_auth_player_uuid") || "",
          });
          sessionStorage.removeItem("elevn_auth_requested_role");
          sessionStorage.removeItem("elevn_auth_player_uuid");
        }
        if (active) setSession(result);
      } catch (loadError) {
        if (active) setError(loadError.message || "Account status could not be loaded.");
      }
    }

    loadSession();
    return () => {
      active = false;
    };
  }, [getToken, isLoaded, isSignedIn, role]);

  if (!isLoaded) return <div className="p-8 text-gray-700">Loading your session...</div>;
  if (!isSignedIn) return <Navigate to="/account" replace state={{ from: location.pathname }} />;
  if (error) return <p className="p-8 text-red-700" role="alert">{error}</p>;
  if (!session) return <div className="p-8 text-gray-700">Loading your account...</div>;

  const destination = destinations[session.role];
  if (!destination) return <Navigate to="/account" replace />;
  if (session.role !== role) {
    return <Navigate to={destination.onboarded ? destination.home : destination.onboarding} replace />;
  }
  if (onboardingOnly && session.onboarded) {
    return <Navigate to={destination.home} replace />;
  }
  if (!onboardingOnly && !session.onboarded) {
    return <Navigate to={destination.onboarding} replace />;
  }
  return children;
}

export function PlayerRoute({ onboardingOnly = false, children }) {
  return <RequireRole role="PLAYER" onboardingOnly={onboardingOnly}>{children}</RequireRole>;
}

export function CoachRoute({ onboardingOnly = false, children }) {
  return <RequireRole role="COACH" onboardingOnly={onboardingOnly}>{children}</RequireRole>;
}

export default RequireRole;
