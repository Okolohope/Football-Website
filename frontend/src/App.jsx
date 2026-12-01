import { Routes, Route } from "react-router-dom"
import Home from "./pages/Home"
import CreateTeam from "./pages/CreateTeam";
import CoachDashboard from "./pages/CoachDashboard";
import CoachRegister from "./pages/CoachRegister";
import PlayerDashboard from "./pages/PlayerDashboard";
import { AuthenticateWithRedirectCallback, useAuth } from "@clerk/clerk-react";
import { CoachRoute, PlayerRoute } from "./components/RequireRole";
import TermsOfService from "./pages/TermsOfService";
import PrivacyPolicy from "./pages/PrivacyPolicy";
import CoachOnboarding from "./pages/CoachOnboarding";
import { Navigate } from "react-router-dom";
import ElevenAppShell from "./components/ElevenAppShell";
import ElevenFeed from "./pages/ElevenFeed";
import ElevenStats from "./pages/ElevenStats";
import ElevenTraining from "./pages/ElevenTraining";
import ElevenMessages from "./pages/ElevenMessages";
import ElevenSettings from "./pages/ElevenSettings";
import ElevenPlayerProfile from "./pages/ElevenPlayerProfile";
import ElevenPolicies from "./pages/ElevenPolicies";
import PlayerTournaments from "./pages/PlayerTournaments";
import PlayerSquad from "./pages/PlayerSquad";
import PublicTournaments from "./pages/PublicTournaments";
import AdminDashboard from "./pages/AdminDashboard";

function RootRoute() {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) return null;
  return isSignedIn ? <Navigate to="/account" replace /> : <Home />;
}

function App(){
  return(
   

    <Routes>

      <Route path="/" element={<RootRoute />} />
      <Route path="/account" element={<CoachRegister/>}/>
      <Route path="/login" element={<CoachRegister/>}/>
      <Route path="/coach/onboarding" element={<CoachRoute onboardingOnly><CoachOnboarding/></CoachRoute>}/>
      <Route path="/terms" element={<TermsOfService/>}/>
      <Route path="/privacy" element={<PrivacyPolicy/>}/>
      <Route path="/admin" element={<AdminDashboard/>} />
      <Route path="/tournaments/browse" element={<PublicTournaments/>}/>
      <Route path="/coach/create-team" element={<CoachRoute><CreateTeam/></CoachRoute>}/>
      <Route path="/coach/squad" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach/attendance" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach/matches" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach/lineup" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach/settings" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach/messages" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach/messages/:conversationId" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach/training" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach/tournaments/:tournamentId" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/coach/tournaments" element={<CoachRoute><CoachDashboard/></CoachRoute>}/>
      <Route path="/player" element={<PlayerRoute onboardingOnly><PlayerDashboard/></PlayerRoute>}/>
      <Route element={<PlayerRoute><ElevenAppShell /></PlayerRoute>}>
        <Route path="/feed" element={<ElevenFeed />} />
        <Route path="/squad" element={<PlayerSquad />} />
        <Route path="/stats" element={<ElevenStats />} />
        <Route path="/training" element={<ElevenTraining />} />
        <Route path="/tournaments" element={<PlayerTournaments />} />
        <Route path="/messages" element={<ElevenMessages />} />
        <Route path="/messages/:conversationId" element={<ElevenMessages />} />
        <Route path="/settings" element={<ElevenSettings />} />
        <Route path="/player/:uuid" element={<ElevenPlayerProfile />} />
        <Route path="/clip/:id" element={<Navigate to="/feed" replace />} />
        <Route path="/post/:id" element={<Navigate to="/feed" replace />} />
        <Route path="/policies/nff" element={<ElevenPolicies />} />
      </Route>
      <Route path="/sso-callback" element={<AuthenticateWithRedirectCallback />} />

    </Routes>
  
  )
}

export default App