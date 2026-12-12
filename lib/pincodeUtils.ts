/**
 * PIN Code & Address Auto-Detection Utilities
 *
 * Automatically detects 6-digit Indian PIN codes from address text
 * and provides city/area to PIN code search for cargo & transport hubs.
 */

export interface PincodeEntry {
  pincode: string;
  area: string;
  city: string;
  district: string;
  state: string;
  stateCode: string;
}

// Extensive dictionary of major commercial, industrial, cargo & transport hubs in India
export const POPULAR_PINCODES: PincodeEntry[] = [
  // Delhi
  { pincode: '110042', area: 'Badli / Badli Industrial Area', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110039', area: 'Bawana / Bawana Industrial Area', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110040', area: 'Narela / Narela DSIIDC', city: 'Delhi', district: 'North Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110006', area: 'Chandni Chowk / Sadar Bazar', city: 'Delhi', district: 'Central Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110005', area: 'Karol Bagh / Anand Parbat', city: 'Delhi', district: 'Central Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110031', area: 'Gandhi Nagar / Geeta Colony', city: 'Delhi', district: 'East Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110020', area: 'Okhla Industrial Area Phase I/II/III', city: 'Delhi', district: 'South Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110028', area: 'Naraina Industrial Area / Mayapuri', city: 'Delhi', district: 'West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110015', area: 'Kirti Nagar / Moti Nagar / Zakhira', city: 'Delhi', district: 'West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110085', area: 'Rohini Sector 1, 2, 3, 4, 5, 6, 8, 9, 13, 14 / Manglam Place', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110086', area: 'Rohini Sector 7, 20, 21, 22 / Sultanpuri / Kirari', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110089', area: 'Rohini Sector 11, 15, 16, 17, 18, 25', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110036', area: 'Alipur / Singhu Border / Bakoli / GT Karnal Road', city: 'Delhi', district: 'North Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110033', area: 'Adarsh Nagar / Jahangirpuri / Sanjay Gandhi Transport Nagar (SGTN)', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110092', area: 'Laxmi Nagar / Shakarpur / Anand Vihar / Patparganj ICD', city: 'Delhi', district: 'East Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '122015', area: 'Sector 18 / Sector 17 / Udyog Vihar Gurugram', city: 'Gurugram', district: 'Gurugram', state: 'Haryana', stateCode: '06' },
  { pincode: '122505', area: 'Garhi Harsaru ICD / Farrukhnagar', city: 'Gurugram', district: 'Gurugram', state: 'Haryana', stateCode: '06' },
  { pincode: '121102', area: 'Palwal / Piyala ICD / Prithla Industrial Area', city: 'Palwal', district: 'Palwal', state: 'Haryana', stateCode: '06' },
  { pincode: '301705', area: 'Kathuwas ICD / Neemrana / Behror', city: 'Alwar', district: 'Alwar', state: 'Rajasthan', stateCode: '08' },
  { pincode: '203207', area: 'Dadri ICD / Greater Noida Dadri', city: 'Gautam Buddha Nagar', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '244001', area: 'Moradabad Brass Market / Transport Nagar', city: 'Moradabad', district: 'Moradabad', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '560002', area: 'Bengaluru Chickpet / Avenue Road / KR Market', city: 'Bengaluru', district: 'Bengaluru Urban', state: 'Karnataka', stateCode: '29' },
  { pincode: '560058', area: 'Peenya Industrial Area Bengaluru', city: 'Bengaluru', district: 'Bengaluru Urban', state: 'Karnataka', stateCode: '29' },
  { pincode: '600001', area: 'Chennai George Town / Parry Corner / Broadway', city: 'Chennai', district: 'Chennai', state: 'Tamil Nadu', stateCode: '33' },
  { pincode: '641001', area: 'Coimbatore Town Hall / Oppanakara Street', city: 'Coimbatore', district: 'Coimbatore', state: 'Tamil Nadu', stateCode: '33' },
  { pincode: '500012', area: 'Hyderabad Begum Bazar / Afzalgunj / Osmangunj', city: 'Hyderabad', district: 'Hyderabad', state: 'Telangana', stateCode: '36' },
  { pincode: '452001', area: 'Indore Rajwada / Siyaganj / Maharani Road', city: 'Indore', district: 'Indore', state: 'Madhya Pradesh', stateCode: '23' },
  { pincode: '800001', area: 'Patna Junction / Fraser Road / Exhibition Road', city: 'Patna', district: 'Patna', state: 'Bihar', stateCode: '10' },
  { pincode: '110034', area: 'Pitampura / Shakurpur / Lawrence Road', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110052', area: 'Ashok Vihar / Wazirpur Industrial Area', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110007', area: 'Kashmere Gate / Mori Gate / Kamla Nagar', city: 'Delhi', district: 'North Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110002', area: 'Daryaganj / Delhi Gate', city: 'Delhi', district: 'Central Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110001', area: 'Connaught Place / Barakhamba Road', city: 'Delhi', district: 'New Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110044', area: 'Tughlakabad / Badarpur / Mohan Co-op', city: 'Delhi', district: 'South Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110041', area: 'Nangloi / Mundka Industrial Area', city: 'Delhi', district: 'West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110043', area: 'Najafgarh / Matiala', city: 'Delhi', district: 'South West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110077', area: 'Dwarka / Sector 1-23', city: 'Delhi', district: 'South West Delhi', state: 'Delhi', stateCode: '07' },
  { pincode: '110092', area: 'Laxmi Nagar / Shakarpur / Anand Vihar', city: 'Delhi', district: 'East Delhi', state: 'Delhi', stateCode: '07' },

  // Haryana (Kundli, Gurgaon, Faridabad, Panipat, Sonipat, etc.)
  { pincode: '131028', area: 'Kundli / Kundli Industrial Area / HSIIDC', city: 'Sonipat', district: 'Sonipat', state: 'Haryana', stateCode: '06' },
  { pincode: '131001', area: 'Sonipat City / Murthal', city: 'Sonipat', district: 'Sonipat', state: 'Haryana', stateCode: '06' },
  { pincode: '131029', area: 'Rai Industrial Area', city: 'Sonipat', district: 'Sonipat', state: 'Haryana', stateCode: '06' },
  { pincode: '122001', area: 'Gurgaon Old City / Sadar Bazar', city: 'Gurugram', district: 'Gurugram', state: 'Haryana', stateCode: '06' },
  { pincode: '122016', area: 'Udyog Vihar Phase I-V / DLF Phase 1-3', city: 'Gurugram', district: 'Gurugram', state: 'Haryana', stateCode: '06' },
  { pincode: '122050', area: 'Manesar / IMT Manesar', city: 'Gurugram', district: 'Gurugram', state: 'Haryana', stateCode: '06' },
  { pincode: '121001', area: 'Faridabad Old / NIT', city: 'Faridabad', district: 'Faridabad', state: 'Haryana', stateCode: '06' },
  { pincode: '121003', area: 'Faridabad Sector 1-15 / Industrial Area', city: 'Faridabad', district: 'Faridabad', state: 'Haryana', stateCode: '06' },
  { pincode: '121004', area: 'Ballabgarh Industrial Area', city: 'Faridabad', district: 'Faridabad', state: 'Haryana', stateCode: '06' },
  { pincode: '132103', area: 'Panipat / Textile Market', city: 'Panipat', district: 'Panipat', state: 'Haryana', stateCode: '06' },
  { pincode: '132001', area: 'Karnal City / Industrial Area', city: 'Karnal', district: 'Karnal', state: 'Haryana', stateCode: '06' },
  { pincode: '134109', area: 'Panchkula / Industrial Area', city: 'Panchkula', district: 'Panchkula', state: 'Haryana', stateCode: '06' },
  { pincode: '133001', area: 'Ambala City / Cantt', city: 'Ambala', district: 'Ambala', state: 'Haryana', stateCode: '06' },
  { pincode: '124001', area: 'Rohtak City / Transport Nagar', city: 'Rohtak', district: 'Rohtak', state: 'Haryana', stateCode: '06' },
  { pincode: '125001', area: 'Hisar / Auto Market', city: 'Hisar', district: 'Hisar', state: 'Haryana', stateCode: '06' },
  { pincode: '124507', area: 'Bahadurgarh / M.I.E. Industrial Area', city: 'Jhajjar', district: 'Jhajjar', state: 'Haryana', stateCode: '06' },

  // Uttar Pradesh (Noida, Greater Noida, Ghaziabad, Kanpur, Agra, etc.)
  { pincode: '201301', area: 'Noida Sector 1 to 15 / Sector 10', city: 'Noida', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '201307', area: 'Noida Sector 57, 58, 59, 60, 62 Industrial Area', city: 'Noida', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '201305', area: 'Noida Phase II / Hosiery Complex', city: 'Noida', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '201306', area: 'Greater Noida / Kasna / Surajpur Site 4', city: 'Greater Noida', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '201310', area: 'Greater Noida Knowledge Park / Pari Chowk', city: 'Greater Noida', district: 'Gautam Buddha Nagar', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '201001', area: 'Ghaziabad City / Navyug Market', city: 'Ghaziabad', district: 'Ghaziabad', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '201009', area: 'Loni Industrial Area', city: 'Ghaziabad', district: 'Ghaziabad', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '201010', area: 'Sahibabad Industrial Area / Mohan Nagar', city: 'Ghaziabad', district: 'Ghaziabad', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '201012', area: 'Kavi Nagar / Bulandshahr Road Industrial Area', city: 'Ghaziabad', district: 'Ghaziabad', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '282001', area: 'Agra Fort / Sanjay Place', city: 'Agra', district: 'Agra', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '282007', area: 'Sikandra Industrial Area', city: 'Agra', district: 'Agra', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '208001', area: 'Kanpur Collectorganj / Nayaganj', city: 'Kanpur', district: 'Kanpur Nagar', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '208022', area: 'Panki Industrial Area / Fazalganj', city: 'Kanpur', district: 'Kanpur Nagar', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '226001', area: 'Lucknow Hazratganj / Aminabad', city: 'Lucknow', district: 'Lucknow', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '226008', area: 'Sarojini Nagar / Amausi Industrial Area', city: 'Lucknow', district: 'Lucknow', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '250001', area: 'Meerut Cantt / Begum Bridge', city: 'Meerut', district: 'Meerut', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '250002', area: 'Partapur Industrial Area', city: 'Meerut', district: 'Meerut', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '221001', area: 'Varanasi Chowk / Godowlia', city: 'Varanasi', district: 'Varanasi', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '202001', area: 'Aligarh Railway Station / GT Road', city: 'Aligarh', district: 'Aligarh', state: 'Uttar Pradesh', stateCode: '09' },
  { pincode: '281001', area: 'Mathura Junction / Dholi Pyau', city: 'Mathura', district: 'Mathura', state: 'Uttar Pradesh', stateCode: '09' },

  // Maharashtra (Mumbai, Bhiwandi, Thane, Pune, etc.)
  { pincode: '421302', area: 'Bhiwandi / Mankoli / Rahnal / Anjur Phata', city: 'Bhiwandi', district: 'Thane', state: 'Maharashtra', stateCode: '27' },
  { pincode: '400001', area: 'Mumbai Fort / Churchgate / Crawford Market', city: 'Mumbai', district: 'Mumbai City', state: 'Maharashtra', stateCode: '27' },
  { pincode: '400003', area: 'Masjid Bunder / Mandvi / Iron Market', city: 'Mumbai', district: 'Mumbai City', state: 'Maharashtra', stateCode: '27' },
  { pincode: '400009', area: 'Chinchbunder / Dongri', city: 'Mumbai', district: 'Mumbai City', state: 'Maharashtra', stateCode: '27' },
  { pincode: '400069', area: 'Andheri East / MIDC / SEEPZ', city: 'Mumbai', district: 'Mumbai Suburban', state: 'Maharashtra', stateCode: '27' },
  { pincode: '400705', area: 'Turbhe / Sanpada / APMC Market', city: 'Navi Mumbai', district: 'Thane', state: 'Maharashtra', stateCode: '27' },
  { pincode: '400703', area: 'Vashi / APMC Fruit & Grain Market', city: 'Navi Mumbai', district: 'Thane', state: 'Maharashtra', stateCode: '27' },
  { pincode: '400601', area: 'Thane West / Wagle Estate Industrial Area', city: 'Thane', district: 'Thane', state: 'Maharashtra', stateCode: '27' },
  { pincode: '411001', area: 'Pune Station / Camp / Nana Peth', city: 'Pune', district: 'Pune', state: 'Maharashtra', stateCode: '27' },
  { pincode: '411018', area: 'Pimpri / Chinchwad / Bhosari MIDC', city: 'Pune', district: 'Pune', state: 'Maharashtra', stateCode: '27' },

  // Gujarat (Surat, Ahmedabad, Vadodara, Rajkot)
  { pincode: '395002', area: 'Surat Ring Road / Textile Market / Begampura', city: 'Surat', district: 'Surat', state: 'Gujarat', stateCode: '24' },
  { pincode: '395003', area: 'Varachha / Diamond Market / Mini Bazar', city: 'Surat', district: 'Surat', state: 'Gujarat', stateCode: '24' },
  { pincode: '394230', area: 'Sachin GIDC / Diamond SEZ', city: 'Surat', district: 'Surat', state: 'Gujarat', stateCode: '24' },
  { pincode: '380001', area: 'Ahmedabad Kalupur / Relief Road', city: 'Ahmedabad', district: 'Ahmedabad', state: 'Gujarat', stateCode: '24' },
  { pincode: '380002', area: 'Sarangpur / New Cloth Market', city: 'Ahmedabad', district: 'Ahmedabad', state: 'Gujarat', stateCode: '24' },
  { pincode: '382445', area: 'Naroda GIDC / Industrial Estate', city: 'Ahmedabad', district: 'Ahmedabad', state: 'Gujarat', stateCode: '24' },
  { pincode: '382415', area: 'Changodar / Moraiya Industrial Area', city: 'Ahmedabad', district: 'Ahmedabad', state: 'Gujarat', stateCode: '24' },
  { pincode: '390001', area: 'Vadodara Mandvi / Alkapuri', city: 'Vadodara', district: 'Vadodara', state: 'Gujarat', stateCode: '24' },
  { pincode: '390010', area: 'Makarpura GIDC Industrial Estate', city: 'Vadodara', district: 'Vadodara', state: 'Gujarat', stateCode: '24' },
  { pincode: '360001', area: 'Rajkot Dharmendra Road / Dhebar Road', city: 'Rajkot', district: 'Rajkot', state: 'Gujarat', stateCode: '24' },
  { pincode: '360002', area: 'Aji GIDC / Bhaktinagar Industrial Area', city: 'Rajkot', district: 'Rajkot', state: 'Gujarat', stateCode: '24' },

  // Rajasthan (Jaipur, Jodhpur, Bhiwadi, Kota)
  { pincode: '302001', area: 'Jaipur MI Road / Johari Bazar', city: 'Jaipur', district: 'Jaipur', state: 'Rajasthan', stateCode: '08' },
  { pincode: '302013', area: 'VKIA / Vishwakarma Industrial Area', city: 'Jaipur', district: 'Jaipur', state: 'Rajasthan', stateCode: '08' },
  { pincode: '302020', area: 'Mansarovar / RIICO Industrial Area', city: 'Jaipur', district: 'Jaipur', state: 'Rajasthan', stateCode: '08' },
  { pincode: '301019', area: 'Bhiwadi / RIICO Industrial Area / Chopanki', city: 'Bhiwadi', district: 'Alwar', state: 'Rajasthan', stateCode: '08' },
  { pincode: '342001', area: 'Jodhpur Railway Station / Sohati Gate', city: 'Jodhpur', district: 'Jodhpur', state: 'Rajasthan', stateCode: '08' },
  { pincode: '342005', area: 'Basni Industrial Area Phase 1-2', city: 'Jodhpur', district: 'Jodhpur', state: 'Rajasthan', stateCode: '08' },

  // Punjab (Ludhiana, Amritsar, Jalandhar)
  { pincode: '141001', area: 'Ludhiana Chaura Bazar / Clock Tower', city: 'Ludhiana', district: 'Ludhiana', state: 'Punjab', stateCode: '03' },
  { pincode: '141003', area: 'Industrial Area A & B / Cheema Chowk', city: 'Ludhiana', district: 'Ludhiana', state: 'Punjab', stateCode: '03' },
  { pincode: '141010', area: 'Focal Point Phase I-VIII', city: 'Ludhiana', district: 'Ludhiana', state: 'Punjab', stateCode: '03' },
  { pincode: '144001', area: 'Jalandhar GT Road / Sports Goods Market', city: 'Jalandhar', district: 'Jalandhar', state: 'Punjab', stateCode: '03' },
  { pincode: '143001', area: 'Amritsar Hall Gate / Katra Ahluwalia', city: 'Amritsar', district: 'Amritsar', state: 'Punjab', stateCode: '03' },

  // West Bengal (Kolkata, Howrah)
  { pincode: '700001', area: 'Kolkata BBD Bagh / Dalhousie', city: 'Kolkata', district: 'Kolkata', state: 'West Bengal', stateCode: '19' },
  { pincode: '700007', area: 'Burrabazar / Posta / Cotton Street', city: 'Kolkata', district: 'Kolkata', state: 'West Bengal', stateCode: '19' },
  { pincode: '711101', area: 'Howrah Station / Kadamtala', city: 'Howrah', district: 'Howrah', state: 'West Bengal', stateCode: '19' },
];

/**
 * Extract an explicit 6-digit PIN code from an address string.
 * Supports:
 * - "PIN: 110086", "Pincode - 110020", "Delhi-110042", "Delhi,110085"
 * - Spaced Indian PIN format "110 085" / "400 003"
 * - Prefers explicit PIN-labeled matches or the LAST valid 6-digit PIN in the address
 *   (so earlier plot/khasra numbers do not override the trailing postal PIN),
 *   while ignoring 10-digit mobile numbers and 15-character GSTINs.
 */
export function extractPincodeFromAddress(address: string): string | null {
  if (!address) return null;
  const cleaned = String(address)
    // Strip 15-char GSTIN tokens (e.g. 07ERUPB5508M1Z9) and 10+ digit phone numbers so digits inside them never false-match
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi, ' ')
    .replace(/\b(?:\+?91[\s\-]?)?[6-9]\d{9}\b/g, ' ');

  // 1. Explicit PIN / PINCODE label match (e.g. "PIN: 110086" or "PIN - 110 085")
  const labeled = cleaned.match(/\b(?:PIN(?:\s*CODE)?|POSTAL(?:\s*CODE)?)\s*[:\-]?\s*([1-9]\d{2})\s*(\d{3})\b/i);
  if (labeled) {
    return `${labeled[1]}${labeled[2]}`;
  }

  // 2. Collect all contiguous 6-digit PIN codes (even after '-', ',', ':')
  const contiguousMatches = Array.from(cleaned.matchAll(/(?:^|[\s,:\-./(])([1-9]\d{5})(?=$|[\s,.\-)/])/g));
  if (contiguousMatches.length > 0) {
    return contiguousMatches[contiguousMatches.length - 1][1];
  }

  // 3. Spaced 3+3 PIN format at end or after state/city/hyphen (e.g. "New Delhi - 110 085")
  const spacedMatches = Array.from(cleaned.matchAll(/(?:^|[\s,:\-])([1-9]\d{2})\s+(\d{3})(?=$|[\s,.)])/g));
  if (spacedMatches.length > 0) {
    const last = spacedMatches[spacedMatches.length - 1];
    return `${last[1]}${last[2]}`;
  }

  return null;
}

/**
 * Search PIN codes based on address keywords, areas, localities, or PIN code digits
 */
export function searchPincodes(query: string, maxResults: number = 8): PincodeEntry[] {
  const clean = String(query || '').trim().toLowerCase();
  if (!clean || clean.length < 2) return [];

  // 1. Direct PIN code prefix match
  if (/^\d{2,6}$/.test(clean)) {
    return POPULAR_PINCODES.filter((p) => p.pincode.startsWith(clean)).slice(0, maxResults);
  }

  // 2. Tokenize search words from address
  const words = clean
    .split(/[\s,.\-\/\\]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !['road', 'street', 'floor', 'plot', 'house', 'near', 'opp', 'lane', 'block', 'sector', 'gali', 'phase'].includes(w));

  // Score matches
  const scored: Array<{ entry: PincodeEntry; score: number }> = [];

  for (const entry of POPULAR_PINCODES) {
    let score = 0;
    const entryText = `${entry.area} ${entry.city} ${entry.district} ${entry.state}`.toLowerCase();

    // Check full clean query match
    if (entryText.includes(clean)) {
      score += 15;
    }

    // Check individual significant words
    for (const w of words) {
      if (entry.area.toLowerCase().includes(w)) {
        score += 8;
      } else if (entry.city.toLowerCase().includes(w)) {
        score += 5;
      } else if (entry.district.toLowerCase().includes(w)) {
        score += 4;
      } else if (entry.state.toLowerCase().includes(w)) {
        score += 2;
      }
    }

    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxResults).map((s) => s.entry);
}

/**
 * Auto-detect the best PIN code candidate directly from a full address string
 */
export function autoDetectPincodeFromAddress(address: string): PincodeEntry | null {
  if (!address) return null;

  // 1. If explicit 6-digit PIN code exists in address
  const explicit = extractPincodeFromAddress(address);
  if (explicit) {
    const known = POPULAR_PINCODES.find((p) => p.pincode === explicit);
    if (known) return known;
    return {
      pincode: explicit,
      area: 'Detected from Address',
      city: '',
      district: '',
      state: '',
      stateCode: '',
    };
  }

  // 2. Search by address text
  // Special handling for Rohini sector numbers (e.g. "Rohini Sec 7" -> 110086, "Rohini Sec 15" -> 110089, "Rohini Sec 3" -> 110085)
  const lower = address.toLowerCase();
  const rohiniSec = lower.match(/rohini[\s,.\-]*(?:sec(?:tor)?\.?\s*)(\d{1,2})\b/);
  if (rohiniSec) {
    const secNum = parseInt(rohiniSec[1], 10);
    if ([7, 20, 21, 22, 23, 24].includes(secNum)) {
      return POPULAR_PINCODES.find((p) => p.pincode === '110086') || null;
    }
    if ([11, 15, 16, 17, 18, 19, 25, 26, 28].includes(secNum)) {
      return POPULAR_PINCODES.find((p) => p.pincode === '110089') || null;
    }
    return POPULAR_PINCODES.find((p) => p.pincode === '110085') || null;
  }

  const results = searchPincodes(address, 1);
  return results.length > 0 ? results[0] : null;
}

/**
 * Async address-to-PIN resolver:
 * 1. Tries explicit 6-digit PIN + local commercial/industrial hub dictionary (`autoDetectPincodeFromAddress`).
 * 2. Falls back to India Post `api.postalpincode.in/postoffice/<locality>` for any Indian town/locality not in the local table.
 */
export async function resolvePincodeFromAddressAsync(
  address: string,
  fallbackPincode: string = '110006'
): Promise<{ pincode: string; entry: PincodeEntry | null }> {
  const syncDetected = autoDetectPincodeFromAddress(address);
  if (syncDetected?.pincode) {
    return { pincode: syncDetected.pincode, entry: syncDetected };
  }

  const clean = String(address || '').trim();
  if (clean.length >= 3) {
    const stopWords = new Set([
      'shop', 'plot', 'floor', 'ground', 'first', 'second', 'third', 'basement',
      'building', 'flat', 'house', 'road', 'street', 'main', 'near', 'opp', 'opposite',
      'complex', 'tower', 'market', 'phase', 'block', 'sector', 'industrial', 'area',
      'estate', 'village', 'gali', 'lane', 'nagar', 'colony', 'india', 'gst', 'gstin',
    ]);
    // Check comma-separated segments from specific locality towards city
    const segments = clean
      .split(/[,/\n]+/)
      .map((s) => s.replace(/[^a-zA-Z\s]/g, ' ').trim())
      .filter((s) => s.length >= 3);

    const candidateQueries: string[] = [];
    for (let i = segments.length - 1; i >= 0; i--) {
      const words = segments[i]
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !stopWords.has(w.toLowerCase()));
      if (words.length > 0) {
        candidateQueries.push(words.slice(0, 2).join(' '));
        if (words[0].length >= 4) candidateQueries.push(words[0]);
      }
    }

    const uniqueQueries = Array.from(new Set(candidateQueries)).slice(0, 3);
    for (const q of uniqueQueries) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1800);
        const res = await fetch(`https://api.postalpincode.in/postoffice/${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (res.ok) {
          const data: any = await res.json();
          if (Array.isArray(data) && data[0]?.Status === 'Success' && Array.isArray(data[0]?.PostOffice) && data[0].PostOffice.length > 0) {
            const po = data[0].PostOffice[0];
            if (po?.Pincode && /^\d{6}$/.test(String(po.Pincode))) {
              const entry: PincodeEntry = {
                pincode: String(po.Pincode),
                area: String(po.Name || q),
                city: String(po.District || po.Block || ''),
                district: String(po.District || ''),
                state: String(po.State || ''),
                stateCode: '',
              };
              return { pincode: entry.pincode, entry };
            }
          }
        }
      } catch {
        // Continue to next token or fallback if offline
      }
    }
  }

  return { pincode: fallbackPincode, entry: null };
}
