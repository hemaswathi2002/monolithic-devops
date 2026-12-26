kube-system   coredns-b665f9f77-vzbpd                  1/1     Running     0             11m
kube-system   helm-install-gateway-api-crd-sdv9g       0/1     Completed   0             11m
kube-system   helm-install-traefik-crd-xt6rs           0/1     Completed   0             11m
kube-system   helm-install-traefik-w8f8w               0/1     Completed   2 (11m ago)   11m
kube-system   local-path-provisioner-6bdf7ff66-f8c6b   1/1     Running     0             11m
kube-system   metrics-server-7ff696777f-m7gps          1/1     Running     0             11m
kube-system   svclb-traefik-e8a7f664-6l58s             2/2     Running     0             10m
kube-system   traefik-7496c46d56-6hhw9                 1/1     Running     0             10m


# Kubernetes Service Communication

In Kubernetes, different components work together to allow pods to communicate with each other.

### 1. CoreDNS – Name Resolution
- CoreDNS is responsible for DNS and service discovery.
- It converts a Kubernetes Service name into its IP address (ClusterIP).
- Pods can communicate using service names instead of remembering IP addresses.

**Example:** `auth-service.default.svc.cluster.local`

### 2. kube-proxy – Traffic Routing
- kube-proxy manages network rules for Kubernetes Services.
- When a pod sends traffic to a Service's ClusterIP, these rules direct the traffic to one of the available backend pods.
- It helps distribute traffic across the backend pods.

### 3. CNI Plugin – Network Connectivity
- CNI stands for Container Network Interface.
- It provides networking for Kubernetes pods.
- It allows pods to communicate with other pods, including across different nodes.
- Examples: Flannel, Calico and Cilium.

### How They Work Together

Example: Pod A wants to communicate with the authentication service.

1. **CoreDNS:** Resolves the authentication service name into its ClusterIP.
2. **kube-proxy:** Network rules route the traffic from the ClusterIP to an available backend pod.
3. **CNI Plugin:** Provides the network connectivity needed for the packet to reach the destination pod.

### Quick Summary

| Component | Responsibility |
|---|---|
| CoreDNS | Resolves service names into IP addresses. |
| kube-proxy | Routes Service traffic to backend pods. |
| CNI Plugin | Provides pod network connectivity. |

**Remember:**
- CoreDNS = Finds the service.
- kube-proxy = Directs the traffic.
- CNI = Provides network connectivity.

## Gateway API CRD Installation

**Pod:** `helm-install-gateway-api-crd`

**Purpose:** Installs Gateway API resource definitions into Kubernetes.

**Important keywords:**

- **CRD:** Adds new resource types to Kubernetes.
- **Gateway API:** Defines how incoming traffic should be routed.
- **GatewayClass:** Identifies the Gateway implementation.
- **Gateway:** Entry point for network traffic.
- **HTTPRoute:** Defines HTTP routing rules.
- **Gateway Controller:** Implements the routing configuration.

**Why Completed?**

It is a one-time installation job. Once the Gateway API definitions are installed, the job finishes.

**Remember:** This pod installs the definitions; it does not handle actual application traffic.

CRD = teaches Kubernetes a new resource type. 
Gateway API = defines traffic-routing resources.
Eg:
https://myapp.com/       → Frontend Service
https://myapp.com/auth   → Auth Service
https://myapp.com/cart   → Cart Service
Controller = makes those routing configurations work


argocd-application-controller	Monitors applications and synchronizes Kubernetes resources with Git.	
argocd-applicationset-controller	Automatically creates Argo CD applications from templates.	
argocd-redis	Provides caching for Argo CD.	
argocd-repo-server	Connects to Git repositories and generates Kubernetes manifests.	
argocd-server	Provides the Argo CD web dashboard and API



