export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  providerId: number | null;
  createdAt: string;
};

export type Service = {
  id: number;
  name: string;
};

export type ProviderSummary = {
  id: number;
  name: string;
  active: boolean;
  subscriptionStatus: string | null;
  totalLeadsReceived: number;
  monthlyLimit: number;
  used: number;
  remaining: number;
  services: Service[];
  quotaMonth?: string | null;
};

export type ProviderListResponse = {
  items: ProviderSummary[];
  total: number;
  page: number;
  limit: number;
};

export type LeadEnquiry = {
  id: string;
  customer: string;
  mobile: string;
  city: string;
  serviceId: number;
  service: Service;
  description: string;
  status: string;
  createdAt: string;
};

export type LeadAssignment = {
  id: string;
  enquiryId: string;
  providerId: number;
  receivedAt: string;
  enquiry: LeadEnquiry;
};

export type LeadPage = {
  items: LeadAssignment[];
  total: number;
  page: number;
  limit: number;
};

export type DashboardStats = {
  total: number;
  registered: number;
  pending: number;
  thisMonth: number;
};

export type EnquiryListResponse = {
  items: Array<LeadEnquiry & { reason: string | null; createdAt: string }>;
  total: number;
  page: number;
  limit: number;
};

export type VerifyPaymentResponse = {
  success: true;
  paymentId: string;
  razorpayPaymentId: string;
  status: 'SUCCESS';
  subscriptionStatus: string;
  monthlyLimit: number;
  used: number;
  remaining: number;
  alreadyProcessed: boolean;
};

export type PaymentHistoryItem = {
  id: string;
  providerId: number;
  providerName: string;
  status: string;
  amount: number;
  currency: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  createdAt: string;
  updatedAt: string;
  events: Array<{ id: string; status: string; createdAt: string }>;
};

export type NotificationItem = {
  id: string;
  assignmentId: string;
  status: string;
  attempts: number;
  lastError: string | null;
  providerId: number;
  providerName: string;
  enquiryId: string;
  customer: string;
  mobile: string;
  city: string;
  service: string;
  receivedAt: string;
};

export type NotificationList = {
  counts: Record<string, number>;
  items: NotificationItem[];
};
