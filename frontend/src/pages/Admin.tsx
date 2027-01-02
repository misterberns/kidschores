import { useState } from 'react';
import { CheckCircle2, User, ClipboardList, Gift, Users, Settings, HelpCircle, Wand2, Target, Bug, Tablet } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useNeedsYou } from '../hooks/useFamily';
import { ApprovalsList, KidsSection, ChoresSection, RewardsSection, ParentsSection, ChallengesSection, FeedbackSection, KioskSection } from '../components/admin';
import { Tab as TabButton, TabList } from '../components/ui';

type Tab = 'approvals' | 'kids' | 'chores' | 'rewards' | 'challenges' | 'parents' | 'kiosk' | 'feedback';

export function Admin() {
  const [activeTab, setActiveTab] = useState<Tab>('approvals');

  const { total: pendingTotal } = useNeedsYou();

  const tabs: { id: Tab; label: string; Icon: typeof CheckCircle2; badge?: number }[] = [
    { id: 'approvals', label: 'Approve', Icon: CheckCircle2, badge: pendingTotal },
    { id: 'kids', label: 'Kids', Icon: User },
    { id: 'chores', label: 'Chores', Icon: ClipboardList },
    { id: 'rewards', label: 'Rewards', Icon: Gift },
    { id: 'challenges', label: 'Challenges', Icon: Target },
    { id: 'parents', label: 'Parents', Icon: Users },
    { id: 'kiosk', label: 'Kiosk', Icon: Tablet },
    { id: 'feedback', label: 'Reports', Icon: Bug },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold flex items-center gap-2 text-text-primary">
          <Settings size={24} className="text-primary-500" />
          Parent Dashboard
        </h1>
        <div className="flex items-center gap-2">
          <Link
            to="/onboarding"
            aria-label="Setup Wizard"
            className="flex items-center justify-center gap-1.5 min-w-11 min-h-11 px-3 rounded-lg text-sm font-medium text-primary-500 hover:bg-primary-50 dark:hover:bg-primary-900/30 transition-colors"
          >
            <Wand2 size={18} />
            <span className="hidden sm:inline">Setup Wizard</span>
          </Link>
          <Link
            to="/help"
            aria-label="Help"
            className="flex items-center justify-center gap-1.5 min-w-11 min-h-11 px-3 rounded-lg text-sm font-medium text-primary-500 hover:bg-primary-50 dark:hover:bg-primary-900/30 transition-colors"
          >
            <HelpCircle size={18} />
            <span className="hidden sm:inline">Help</span>
          </Link>
        </div>
      </div>

      {/* Tabs */}
      <TabList label="Admin sections" className="pb-2">
        {tabs.map((tab) => {
          const IconComponent = tab.Icon;
          return (
            <TabButton
              key={tab.id}
              shape="card"
              selected={activeTab === tab.id}
              data-testid={`tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <IconComponent size={18} />
              <span>{tab.label}</span>
              {!!tab.badge && (
                <span data-testid="pending-badge" className="bg-accent-500 text-text-inverse text-xs px-2 py-0.5 rounded-full">
                  {tab.badge}
                </span>
              )}
            </TabButton>
          );
        })}
      </TabList>

      {/* Tab Content */}
      {activeTab === 'approvals' && <ApprovalsList />}
      {activeTab === 'kids' && <KidsSection />}
      {activeTab === 'chores' && <ChoresSection />}
      {activeTab === 'rewards' && <RewardsSection />}
      {activeTab === 'challenges' && <ChallengesSection />}
      {activeTab === 'parents' && <ParentsSection />}
      {activeTab === 'kiosk' && <KioskSection />}
      {activeTab === 'feedback' && <FeedbackSection />}
    </div>
  );
}
