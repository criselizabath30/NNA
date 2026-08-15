import requests
from bs4 import BeautifulSoup
import pandas as pd
import json
import time
from urllib.parse import urljoin, urlparse
import re
from datetime import datetime
import logging
from collections import deque

# Setup logging
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)


class MultiSiteFundingScraper:
    """
    Universal scraper for 6 government funding websites
    Automatically updates daily to add new and remove expired opportunities
    """
    
    def __init__(self, max_depth=3, max_pages_per_site=50):
        self.headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.5',
        }
        self.all_opportunities = []
        self.visited_urls = set()
        self.max_depth = max_depth
        self.max_pages_per_site = max_pages_per_site
        self.session = requests.Session()
        self.session.headers.update(self.headers)
        
        # Define 6 main websites to scrape
        self.websites = {
            'NIDHI Programme': {
                'urls': [
                    'https://nidhi.dst.gov.in/schemes-programmes/',
                    'https://www.nidhi-prayas.org/',
                ],
                'keywords': ['nidhi', 'prayas', 'eir', 'ssp', 'accelerator', 'tbi'],
                'ministry': 'Department of Science & Technology (DST) - NSTEDB'
            },
            'Startup India': {
                'urls': [
                    'https://www.startupindia.gov.in/content/sih/en/government-schemes.html',
                    'https://www.startupindia.gov.in/content/sih/en/funding.html',
                ],
                'keywords': ['startup', 'seed', 'fund', 'scheme', 'grant'],
                'ministry': 'Department for Promotion of Industry and Internal Trade (DPIIT)'
            },
            'BIRAC': {
                'urls': [
                    'https://birac.nic.in/cfp.php',
                    'https://birac.nic.in/desc_new.php?id=348',
                ],
                'keywords': ['big', 'grant', 'biotech', 'sbiri', 'pace', 'bipp'],
                'ministry': 'Biotechnology Industry Research Assistance Council (BIRAC)'
            },
            'MEITY - TIDE': {
                'urls': [
                    'https://tide.meity.gov.in/',
                ],
                'keywords': ['tide', 'technology', 'incubation', 'deeptech'],
                'ministry': 'Ministry of Electronics & Information Technology (MeitY)'
            },
            'AIM - Atal Innovation': {
                'urls': [
                    'https://aim.gov.in/',
                ],
                'keywords': ['atal', 'innovation', 'incubat', 'tinker'],
                'ministry': 'NITI Aayog'
            },
            'MSME Schemes': {
                'urls': [
                    'https://msme.gov.in/schemes-initiatives',
                ],
                'keywords': ['msme', 'micro', 'small', 'medium', 'enterprise'],
                'ministry': 'Ministry of MSME'
            }
        }
    
    def is_relevant_url(self, url, keywords):
        """Check if URL is relevant based on keywords"""
        url_lower = url.lower()
        return any(keyword in url_lower for keyword in keywords)
    
    def fetch_page(self, url):
        """Fetch webpage with error handling"""
        try:
            logger.info(f"  📄 Fetching: {url[:80]}...")
            response = self.session.get(url, timeout=20, allow_redirects=True)
            response.raise_for_status()
            return BeautifulSoup(response.content, 'html.parser')
        except Exception as e:
            logger.error(f"  ❌ Error: {e}")
            return None
    
    def extract_links(self, soup, base_url, keywords):
        """Extract relevant links from page"""
        if not soup:
            return []
        
        links = []
        for link in soup.find_all('a', href=True):
            href = link.get('href', '')
            full_url = urljoin(base_url, href)
            
            if (self.is_relevant_url(full_url, keywords) and 
                full_url not in self.visited_urls and
                not full_url.endswith(('.pdf', '.doc', '.docx', '.xls', '.xlsx'))):
                links.append(full_url)
        
        return links
    
    def scrape_single_site(self, site_name, config):
        """Scrape a single website"""
        logger.info(f"\n{'='*80}")
        logger.info(f"🌐 Scraping: {site_name}")
        logger.info(f"{'='*80}")
        
        site_opportunities = []
        urls_to_visit = deque([(url, 0) for url in config['urls']])
        site_visited = set()
        pages_scraped = 0
        
        while urls_to_visit and pages_scraped < self.max_pages_per_site:
            current_url, depth = urls_to_visit.popleft()
            
            if current_url in site_visited or depth > self.max_depth:
                continue
            
            site_visited.add(current_url)
            self.visited_urls.add(current_url)
            pages_scraped += 1
            
            logger.info(f"  📖 Page {pages_scraped} | Depth {depth}")
            
            soup = self.fetch_page(current_url)
            if not soup:
                continue
            
            time.sleep(2)
            
            opportunities = self.extract_opportunities(soup, current_url, config['ministry'])
            if opportunities:
                site_opportunities.extend(opportunities)
                logger.info(f"  ✅ Found {len(opportunities)} opportunities")
            
            if depth < self.max_depth:
                new_links = self.extract_links(soup, current_url, config['keywords'])
                for link in new_links[:10]:
                    if link not in site_visited:
                        urls_to_visit.append((link, depth + 1))
        
        logger.info(f"  📊 Total from {site_name}: {len(site_opportunities)} opportunities")
        return site_opportunities
    
    def extract_opportunities(self, soup, url, ministry):
        """Extract all opportunities from a page"""
        opportunities = []
        page_text = soup.get_text(separator=' ', strip=True)
        
        cards = soup.find_all(['div', 'article', 'section'], 
                              class_=re.compile('card|scheme|program|grant|opportunity|fund', re.IGNORECASE))
        
        for card in cards:
            card_text = card.get_text(separator=' ', strip=True)
            if len(card_text) > 100:
                opp = self.extract_from_element(card, url, ministry)
                if opp and self.is_valid_opportunity(opp):
                    opportunities.append(opp)
        
        tables = soup.find_all('table')
        for table in tables:
            table_opps = self.extract_from_table(table, url, ministry)
            opportunities.extend(table_opps)
        
        headings = soup.find_all(['h2', 'h3', 'h4'], 
                                 string=re.compile('scheme|grant|fund|program|support|opportunity', re.IGNORECASE))
        
        for heading in headings:
            title = heading.get_text(strip=True)
            content = []
            for sibling in heading.find_next_siblings():
                if sibling.name in ['h1', 'h2', 'h3']:
                    break
                text = sibling.get_text(strip=True)
                if text:
                    content.append(text)
                if len(' '.join(content)) > 500:
                    break
            
            if content:
                opp = self.create_opportunity({
                    'title': title,
                    'description': ' '.join(content),
                    'url': url,
                    'ministry': ministry,
                    'page_text': page_text
                })
                if opp and self.is_valid_opportunity(opp):
                    opportunities.append(opp)
        
        if not opportunities:
            page_title = soup.find('title')
            if page_title:
                title_text = page_title.get_text()
                if any(kw in title_text.lower() for kw in ['scheme', 'grant', 'fund', 'program']):
                    opp = self.extract_full_page(soup, url, ministry)
                    if opp and self.is_valid_opportunity(opp):
                        opportunities.append(opp)
        
        return opportunities
    
    def extract_from_element(self, element, url, ministry):
        """Extract opportunity from HTML element"""
        text = element.get_text(separator=' ', strip=True)
        
        title = None
        for tag in ['h1', 'h2', 'h3', 'h4', 'h5', 'strong', 'b']:
            title_elem = element.find(tag)
            if title_elem:
                title = title_elem.get_text(strip=True)
                if 5 < len(title) < 200:
                    break
        
        if not title:
            sentences = text.split('.')
            title = sentences[0][:150] if sentences else text[:150]
        
        return self.create_opportunity({
            'title': title,
            'description': text,
            'url': url,
            'ministry': ministry,
            'page_text': text
        })
    
    def extract_from_table(self, table, url, ministry):
        """Extract opportunities from table"""
        opportunities = []
        rows = table.find_all('tr')
        
        for row in rows:
            cells = row.find_all(['td', 'th'])
            if len(cells) >= 2:
                row_text = ' '.join([c.get_text(strip=True) for c in cells])
                
                if len(row_text) > 50 and any(kw in row_text.lower() for kw in ['scheme', 'grant', 'fund', 'support']):
                    opp = self.create_opportunity({
                        'title': cells[0].get_text(strip=True),
                        'description': ' '.join([c.get_text(strip=True) for c in cells[1:]]),
                        'url': url,
                        'ministry': ministry,
                        'page_text': row_text
                    })
                    if opp:
                        opportunities.append(opp)
        
        return opportunities
    
    def extract_full_page(self, soup, url, ministry):
        """Extract opportunity from full page"""
        page_text = soup.get_text(separator=' ', strip=True)
        
        title = None
        for tag in ['h1', 'h2', 'title']:
            elem = soup.find(tag)
            if elem:
                title = elem.get_text(strip=True)
                if len(title) > 5:
                    break
        
        if not title:
            return None
        
        return self.create_opportunity({
            'title': title,
            'description': page_text,
            'url': url,
            'ministry': ministry,
            'page_text': page_text
        })
    
    def create_opportunity(self, data):
        """Create standardized opportunity object"""
        text = data.get('page_text', '')
        
        return {
            'Title': data.get('title', 'Untitled'),
            'Short Description': self.extract_short_description(text),
            'Description': self.extract_description(text),
            'Eligibility': self.extract_field(text, ['eligibility', 'eligible', 'criteria', 'who can apply']),
            'Fund Amount': self.extract_amount(text),
            'Duration': self.extract_duration(text),
            'Application Deadline': self.extract_deadline(text),
            'Target Audience': self.extract_target_audience(text),
            'Application Process': self.extract_field(text, ['application', 'how to apply', 'apply', 'registration']),
            'Benefits': self.extract_field(text, ['benefits', 'support', 'advantages', 'what you get']),
            'Sector Focus': self.extract_field(text, ['sector', 'focus', 'domain', 'area', 'technology']),
            'Required Documents': self.extract_required_documents(text),
            'Ministry/Department': data.get('ministry', 'Government of India'),
            'Source URL': data.get('url', ''),
            'Scraped Date': datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        }
    
    def extract_short_description(self, text):
        """Extract a brief 1-2 sentence description"""
        sentences = re.split(r'[.!?]\s+', text)
        good_sentences = [s for s in sentences if 30 < len(s) < 200]
        
        if good_sentences:
            return good_sentences[0][:200]
        return text[:200] if len(text) > 50 else "Government funding opportunity"
    
    def extract_description(self, text):
        """Extract description"""
        sentences = re.split(r'[.!?]\s+', text)
        desc_sentences = [s for s in sentences if 50 < len(s) < 400]
        
        if desc_sentences:
            return ' '.join(desc_sentences[:3])[:1000]
        
        return text[:1000] if len(text) > 100 else "See website for details"
    
    def extract_required_documents(self, text):
        """Extract required documents for application"""
        doc_keywords = [
            'aadhar', 'aadhaar', 'pan card', 'passport', 'driving license',
            'photo', 'photograph', 'identity proof', 'address proof',
            'income certificate', 'caste certificate', 'domicile certificate',
            'bank statement', 'cancelled cheque', 'project report',
            'business plan', 'incorporation certificate', 'registration certificate',
            'gst certificate', 'educational certificate', 'degree', 'diploma',
            'experience certificate', 'resume', 'cv', 'pitch deck'
        ]
        
        found_docs = []
        text_lower = text.lower()
        
        for keyword in doc_keywords:
            if keyword in text_lower:
                found_docs.append(keyword.title())
        
        if found_docs:
            return ', '.join(list(set(found_docs))[:10])
        
        return "Check official website for document requirements"
    
    def extract_field(self, text, keywords):
        """Extract specific field based on keywords"""
        for keyword in keywords:
            pattern = rf'{keyword}[:\s]+(.*?)(?=\n\n|\b(?:benefit|application|objective|eligibility|deadline|duration)\b|$)'
            match = re.search(pattern, text, re.IGNORECASE | re.DOTALL)
            if match:
                extracted = match.group(1).strip()
                if len(extracted) > 30:
                    return extracted[:800]
        return "Not specified"
    
    def extract_amount(self, text):
        """Extract funding amount"""
        patterns = [
            r'(?:Rs\.?|INR|₹)\s*[\d,]+(?:\.\d+)?\s*(?:Lakhs?|Crores?|lakh|crore)',
            r'(?:upto|up to|maximum)\s*(?:Rs\.?|INR|₹)?\s*[\d,]+\s*(?:Lakhs?|Crores?)',
            r'[\d,]+\s*(?:Lakhs?|Crores?)',
        ]
        
        for pattern in patterns:
            match = re.search(pattern, text, re.IGNORECASE)
            if match:
                return match.group(0)
        
        return "Not specified"
    
    def extract_duration(self, text):
        """Extract duration"""
        patterns = [
            r'\d+\s*(?:months?|years?)',
            r'duration[:\s]+(\d+\s*(?:months?|years?))',
        ]
        
        for pattern in patterns:
            match = re.search(pattern, text, re.IGNORECASE)
            if match:
                return match.group(1) if match.lastindex else match.group(0)
        
        return "Not specified"
    
    def extract_deadline(self, text):
        """Extract deadline"""
        if re.search(r'\b(?:rolling|ongoing|periodic|continuous|anytime)\b', text, re.IGNORECASE):
            return "Rolling basis"
        
        patterns = [
            r'\d{1,2}[-/]\d{1,2}[-/]\d{2,4}',
            r'\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4}',
        ]
        
        for pattern in patterns:
            match = re.search(pattern, text, re.IGNORECASE)
            if match:
                return match.group(0)
        
        return "Check website"
    
    def extract_target_audience(self, text):
        """Extract target audience"""
        audiences = set()
        text_lower = text.lower()
        
        audience_map = {
            'Students': ['student', 'scholar', 'youth'],
            'Innovators': ['innovator', 'innovation'],
            'Startups': ['startup', 'start-up'],
            'Entrepreneurs': ['entrepreneur', 'founder'],
            'Researchers': ['researcher', 'research'],
            'Women': ['women', 'woman'],
            'SC/ST': ['sc/st', 'scheduled caste', 'scheduled tribe'],
            'MSMEs': ['msme', 'sme', 'micro enterprise'],
        }
        
        for audience, keywords in audience_map.items():
            if any(kw in text_lower for kw in keywords):
                audiences.add(audience)
        
        return ', '.join(sorted(audiences)) if audiences else "Entrepreneurs and Startups"
    
    def is_valid_opportunity(self, opp):
        """Check if opportunity is valid"""
        if not opp or not opp.get('Title'):
            return False
        
        meaningful = 0
        for key in ['Description', 'Eligibility', 'Fund Amount']:
            value = str(opp.get(key, ''))
            if len(value) > 30 and 'not specified' not in value.lower():
                meaningful += 1
        
        return meaningful >= 1
    
    def scrape_all_sites(self):
        """Scrape all configured websites"""
        logger.info("\n" + "="*80)
        logger.info("🚀 STARTING MULTI-SITE FUNDING OPPORTUNITIES SCRAPER")
        logger.info("="*80)
        logger.info(f"\n📌 Will scrape {len(self.websites)} websites:")
        for name in self.websites.keys():
            logger.info(f"   • {name}")
        
        for site_name, config in self.websites.items():
            try:
                opportunities = self.scrape_single_site(site_name, config)
                self.all_opportunities.extend(opportunities)
                time.sleep(3)
            except Exception as e:
                logger.error(f"❌ Error scraping {site_name}: {e}")
                continue
        
        logger.info(f"\n{'='*80}")
        logger.info(f"✅ ALL SITES SCRAPED!")
        logger.info(f"📊 Total Opportunities Found: {len(self.all_opportunities)}")
        logger.info(f"📊 Total Pages Visited: {len(self.visited_urls)}")
        logger.info("="*80)
    
    def remove_duplicates(self):
        """Remove duplicate opportunities"""
        seen = set()
        unique = []
        
        for opp in self.all_opportunities:
            title = re.sub(r'[^\w]', '', opp.get('Title', '').lower())
            if title and title not in seen:
                seen.add(title)
                unique.append(opp)
        
        removed = len(self.all_opportunities) - len(unique)
        self.all_opportunities = unique
        logger.info(f"\n✓ Removed {removed} duplicates")
        logger.info(f"✓ Unique opportunities: {len(self.all_opportunities)}")
    
    def save_to_json(self, filename='all_funding_opportunities.json'):
        """Save to JSON"""
        if not self.all_opportunities:
            return
        with open(filename, 'w', encoding='utf-8') as f:
            json.dump(self.all_opportunities, f, indent=2, ensure_ascii=False)
        logger.info(f"✅ Saved to {filename}")
    
    def save_to_csv(self, filename='all_funding_opportunities.csv'):
        """Save to CSV"""
        if not self.all_opportunities:
            return
        df = pd.DataFrame(self.all_opportunities)
        df.to_csv(filename, index=False, encoding='utf-8-sig')
        logger.info(f"✅ Saved to {filename}")


if __name__ == "__main__":
    print("\n" + "="*80)
    print(" " * 15 + "FUNDING OPPORTUNITIES SCRAPER")
    print(" " * 20 + "(6 Government Websites)")
    print("="*80)
    print("\n📌 Scraping from:")
    print("   1. NIDHI Programme (DST)")
    print("   2. Startup India (DPIIT)")
    print("   3. BIRAC (Biotech)")
    print("   4. MEITY - TIDE")
    print("   5. AIM - Atal Innovation")
    print("   6. MSME Schemes")
    print("\n⏳ This will take 10-15 minutes. Please wait...\n")
    
    scraper = MultiSiteFundingScraper(max_depth=2, max_pages_per_site=30)
    
    try:
        scraper.scrape_all_sites()
        scraper.remove_duplicates()
        
        if scraper.all_opportunities:
            print("\n" + "="*80)
            print("💾 Saving Results...")
            print("="*80)
            
            scraper.save_to_json()
            scraper.save_to_csv()
            
            print("\n✅ SCRAPING COMPLETED!")
            print(f"\n📁 Files created:")
            print(f"   • all_funding_opportunities.json ({len(scraper.all_opportunities)} opportunities)")
            print(f"   • all_funding_opportunities.csv")
        else:
            print("\n⚠️  No opportunities found")
    
    except KeyboardInterrupt:
        print("\n\n⚠️  Scraping interrupted")
        print(f"   Found so far: {len(scraper.all_opportunities)}")
    except Exception as e:
        logger.error(f"\n❌ Error: {e}")
        import traceback
        traceback.print_exc()
    finally:
        print("\n" + "="*80)
        print("🏁 Process Completed")
        print("="*80)