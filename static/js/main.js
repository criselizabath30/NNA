let allOpportunities = [];

document.addEventListener("DOMContentLoaded", () => {
    loadFilters();
    loadOpportunities();
    loadStats();
    
    document.getElementById("searchBox").addEventListener("input", debounce(applyFilters, 500));
});

// Load filter options
function loadFilters() {
    fetch("/api/filters")
        .then(res => res.json())
        .then(data => {
            const ministryFilter = document.getElementById("ministryFilter");
            ministryFilter.innerHTML = '<option value="all">All Ministries</option>';
            data.ministries.forEach(ministry => {
                ministryFilter.innerHTML += `<option value="${escapeHtml(ministry)}">${escapeHtml(ministry)}</option>`;
            });
            
            const sectorFilter = document.getElementById("sectorFilter");
            sectorFilter.innerHTML = '<option value="all">All Sectors</option>';
            
            const commonSectors = [
                'Technology', 'Biotechnology', 'Healthcare', 'Agriculture',
                'Manufacturing', 'Services', 'Education', 'Energy',
                'Environment', 'Innovation', 'Research'
            ];
            
            commonSectors.forEach(sector => {
                sectorFilter.innerHTML += `<option value="${sector}">${sector}</option>`;
            });
            
            data.sectors.forEach(sector => {
                if (!commonSectors.includes(sector)) {
                    sectorFilter.innerHTML += `<option value="${escapeHtml(sector)}">${escapeHtml(sector)}</option>`;
                }
            });
        })
        .catch(err => {
            console.error("Error loading filters:", err);
        });
}

// Load opportunities with filters
function loadOpportunities() {
    const searchBox = document.getElementById("searchBox");
    const ministryFilter = document.getElementById("ministryFilter");
    const genderFilter = document.getElementById("genderFilter");
    const sectorFilter = document.getElementById("sectorFilter");
    
    const params = new URLSearchParams({
        search: searchBox.value,
        ministry: ministryFilter.value,
        gender: genderFilter.value,
        sector: sectorFilter.value
    });
    
    const list = document.getElementById("opportunitiesList");
    list.innerHTML = '<div class="empty-state"><h2>⏳ Loading...</h2><p>Fetching opportunities...</p></div>';
    
    fetch(`/api/opportunities?${params}`)
        .then(res => res.json())
        .then(data => {
            allOpportunities = data.opportunities || [];
            
            document.getElementById("totalCount").innerText = data.total || 0;
            document.getElementById("filteredCount").innerText = data.filtered || 0;
            document.getElementById("lastUpdated").innerText = data.last_updated || "Unknown";
            
            displayOpportunities(allOpportunities);
        })
        .catch(err => {
            console.error("Error loading data:", err);
            list.innerHTML = `
                <div class="empty-state">
                    <h2>❌ Error loading data</h2>
                    <p>Please check if the Flask server is running and data file exists.</p>
                    <p style="margin-top: 10px; font-size: 0.9em; color: #999;">Error: ${err.message}</p>
                </div>`;
        });
}

// Display opportunities
function displayOpportunities(opportunities) {
    const list = document.getElementById("opportunitiesList");
    list.innerHTML = "";
    
    if (opportunities.length === 0) {
        list.innerHTML = `
            <div class="empty-state">
                <h2>🔍 No opportunities found</h2>
                <p>Try adjusting your filters or search terms</p>
            </div>`;
        return;
    }
    
    opportunities.forEach((opp, index) => {
        const card = document.createElement("div");
        card.className = "opportunity-card";
        
        const shortDesc = opp["Short Description"] || opp.Description?.substring(0, 150) + "..." || "Government funding opportunity";
        const description = opp.Description || "No description available";
        const truncatedDesc = description.length > 300 
            ? description.substring(0, 300) + "..." 
            : description;
        
        card.innerHTML = `
            <h3>${escapeHtml(opp.Title || "Untitled Opportunity")}</h3>
            
            <div class="short-desc">
                💡 ${escapeHtml(shortDesc)}
            </div>
            
            <p>${escapeHtml(truncatedDesc)}</p>
            
            <div class="opportunity-details">
                ${opp["Fund Amount"] && opp["Fund Amount"] !== "Not specified" ? `
                    <div class="detail-item">
                        <strong>💰 Fund Amount</strong>
                        <span>${escapeHtml(opp["Fund Amount"])}</span>
                    </div>
                ` : ''}
                
                ${opp["Target Audience"] && opp["Target Audience"] !== "Not specified" ? `
                    <div class="detail-item">
                        <strong>👥 Target Audience</strong>
                        <span>${escapeHtml(opp["Target Audience"])}</span>
                    </div>
                ` : ''}
                
                ${opp["Application Deadline"] && opp["Application Deadline"] !== "Check website" ? `
                    <div class="detail-item">
                        <strong>📅 Deadline</strong>
                        <span>${escapeHtml(opp["Application Deadline"])}</span>
                    </div>
                ` : ''}
                
                ${opp["Duration"] && opp["Duration"] !== "Not specified" ? `
                    <div class="detail-item">
                        <strong>⏱️ Duration</strong>
                        <span>${escapeHtml(opp["Duration"])}</span>
                    </div>
                ` : ''}
            </div>
            
            <div class="tags">
                <span class="tag tag-ministry">
                    🏛️ ${escapeHtml(opp["Ministry/Department"] || "Government of India")}
                </span>
                
                ${opp["Sector Focus"] && opp["Sector Focus"] !== "Not specified" ? `
                    <span class="tag tag-audience">
                        🎯 ${escapeHtml(opp["Sector Focus"])}
                    </span>
                ` : ''}
            </div>
            
            <button class="apply-button" onclick='showDocumentModal(${JSON.stringify(opp).replace(/'/g, "\\'")})'>
                📋 Click to Apply
            </button>
        `;
        
        list.appendChild(card);
    });
}

// Show document requirements modal
function showDocumentModal(opportunity) {
    const modal = document.getElementById("documentModal");
    const modalBody = document.getElementById("modalBody");
    
    const requiredDocs = opportunity["Required Documents"] || "Check official website for document requirements";
    const eligibility = opportunity["Eligibility"] || "Not specified";
    const applicationProcess = opportunity["Application Process"] || "Visit the official website for application details";
    
    // Parse documents into a list
    let docListHTML = '';
    if (requiredDocs && requiredDocs !== "Check official website for document requirements") {
        const docs = requiredDocs.split(',').map(d => d.trim());
        docListHTML = `
            <div class="doc-list">
                <h3>📄 Documents Required:</h3>
                <ul>
                    ${docs.map(doc => `<li>${escapeHtml(doc)}</li>`).join('')}
                </ul>
            </div>
        `;
    } else {
        docListHTML = `
            <div class="doc-list">
                <h3>📄 Documents Required:</h3>
                <p style="padding: 15px; color: #666;">
                    Please check the official website for specific document requirements.
                    Typically required documents may include:
                </p>
                <ul>
                    <li>Identity Proof (Aadhar Card / PAN Card)</li>
                    <li>Address Proof</li>
                    <li>Business Registration Certificate (if applicable)</li>
                    <li>Bank Account Details</li>
                    <li>Project/Business Plan</li>
                    <li>Educational Certificates</li>
                    <li>Photographs</li>
                </ul>
            </div>
        `;
    }
    
    modalBody.innerHTML = `
        <h3>🎯 ${escapeHtml(opportunity.Title)}</h3>
        
        ${docListHTML}
        
        <div class="doc-list">
            <h3>✅ Eligibility Criteria:</h3>
            <p style="padding: 15px; line-height: 1.8; color: #333;">
                ${escapeHtml(eligibility)}
            </p>
        </div>
        
        <div class="doc-list">
            <h3>📝 Application Process:</h3>
            <p style="padding: 15px; line-height: 1.8; color: #333;">
                ${escapeHtml(applicationProcess)}
            </p>
        </div>
        
        <a href="${escapeHtml(opportunity["Source URL"] || '#')}" 
           target="_blank" 
           rel="noopener noreferrer" 
           class="modal-apply-btn">
            🚀 Proceed to Application Portal
        </a>
    `;
    
    modal.style.display = "block";
}

// Close modal
function closeModal() {
    document.getElementById("documentModal").style.display = "none";
}

// Close modal when clicking outside
window.onclick = function(event) {
    const modal = document.getElementById("documentModal");
    if (event.target == modal) {
        modal.style.display = "none";
    }
}

// Load statistics
function loadStats() {
    fetch("/api/stats")
        .then(res => res.json())
        .then(data => {
            document.getElementById("womenCount").innerText = data.women_focused || 0;
            document.getElementById("scstCount").innerText = data.sc_st_focused || 0;
        })
        .catch(err => {
            console.error("Error loading stats:", err);
        });
}

// Manual update trigger
function manualUpdate() {
    const btn = event.target;
    const originalText = btn.innerHTML;
    btn.innerHTML = '⏳ Updating...';
    btn.disabled = true;
    
    fetch("/api/scrape-now")
        .then(res => res.json())
        .then(data => {
            if (data.status === "success") {
                alert("✅ Update started! This will take 10-15 minutes. The page will automatically refresh when complete.");
                // Poll for updates every 30 seconds
                const pollInterval = setInterval(() => {
                    loadOpportunities();
                    loadStats();
                }, 30000);
                
                // Stop polling after 20 minutes
                setTimeout(() => {
                    clearInterval(pollInterval);
                    btn.innerHTML = originalText;
                    btn.disabled = false;
                }, 1200000);
            } else {
                alert("❌ Error starting update: " + data.message);
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        })
        .catch(err => {
            console.error("Error triggering update:", err);
            alert("❌ Error starting update. Please try again.");
            btn.innerHTML = originalText;
            btn.disabled = false;
        });
}

// Apply filters
function applyFilters() {
    loadOpportunities();
}

// Reset filters
function resetFilters() {
    document.getElementById("searchBox").value = "";
    document.getElementById("ministryFilter").value = "all";
    document.getElementById("genderFilter").value = "all";
    document.getElementById("sectorFilter").value = "all";
    loadOpportunities();
}

// Utility: Debounce function
function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

// Utility: Escape HTML to prevent XSS
function escapeHtml(text) {
    if (!text) return '';
    const map = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;'
    };
    return text.toString().replace(/[&<>"']/g, m => map[m]);
}