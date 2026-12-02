import { useEffect, useState } from "react";
import { useAuth, useUser } from "@clerk/clerk-react";
import { Navigate, useNavigate } from "react-router-dom";
import PlayerProfileSetup from "../components/PlayerProfileSetup";
import { GO_API_BASE } from "../services/apiBase";

const API_URL = GO_API_BASE;

function PlayerDashboard() {
  const { user, isLoaded } = useUser();

  if (!isLoaded) return <p className="p-6 text-white">Loading your profile...</p>;
  return <PlayerOnboarding key={user.id} />;
}

function PlayerOnboarding() {
  const { getToken } = useAuth();
  const navigate = useNavigate();
  const [profile, setProfile] = useState(undefined);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let active = true;

    async function loadProfile() {
      try {
        const token = await getToken();
        if (!token) throw new Error("Your session has expired. Please sign in again.");
        const response = await fetch(`${API_URL}/api/player/profile`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (response.status === 404) {
          if (active) setProfile(null);
          return;
        }
        if (!response.ok) {
          const message = (await response.text()).trim();
          throw new Error(message || "We could not load your profile. Please try again.");
        }
        if (active) setProfile(await response.json());
      } catch (error) {
        if (active) setLoadError(error.message);
      }
    }

    loadProfile();
    return () => {
      active = false;
    };
  }, [getToken]);

  if (loadError) return <p className="p-6 text-red-200" role="alert">{loadError}</p>;
  if (profile === undefined) return <p className="p-6 text-white">Loading your profile...</p>;
  if (profile) return <Navigate to="/feed" replace />;

  return <PlayerProfileSetup onComplete={() => navigate("/feed", { replace: true })} />;
}

export default PlayerDashboard;
