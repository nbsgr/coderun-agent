// https://docs.aws.amazon.com/bedrock/latest/userguide/endpoints-region-availability.html
var regions = {
  'us-east-1': 'N. Virginia',
  'us-east-2': 'Ohio',
  'us-west-1': 'N. California',
  'us-west-2': 'Oregon',
  'ca-central-1': 'Canada',
  'ca-west-1': 'Calgary',
  'mx-central-1': 'Mexico',
  'eu-central-1': 'Frankfurt',
  'eu-central-2': 'Zurich',
  'eu-north-1': 'Stockholm',
  'eu-south-1': 'Milan',
  'eu-south-2': 'Spain',
  'eu-west-1': 'Ireland',
  'eu-west-2': 'London',
  'eu-west-3': 'Paris',
  'ap-east-2': 'Taipei',
  'ap-northeast-1': 'Tokyo',
  'ap-northeast-2': 'Seoul',
  'ap-northeast-3': 'Osaka',
  'ap-south-1': 'Mumbai',
  'ap-south-2': 'Hyderabad',
  'ap-southeast-1': 'Singapore',
  'ap-southeast-2': 'Sydney',
  'ap-southeast-3': 'Jakarta',
  'ap-southeast-4': 'Melbourne',
  'ap-southeast-5': 'Malaysia',
  'ap-southeast-6': 'New Zealand',
  'ap-southeast-7': 'Thailand',
  'il-central-1': 'Tel Aviv',
  'me-central-1': 'UAE',
  'me-south-1': 'Bahrain',
  'af-south-1': 'Cape Town',
  'sa-east-1': 'São Paulo',
  'us-gov-east-1': 'GovCloud US-East',
  'us-gov-west-1': 'GovCloud US-West'
};

export function regionOptions() {
  var html = '';
  for (var region of Object.keys(regions)) {
    html += '<option value="' + region + '">' + region + ' (' + regions[region] + ')</option>';
  }
  return html + '<option value="custom">Enter a region or Bedrock URL...</option>';
}

export function setRegion(select, custom, endpoint) {
  var region = endpoint?.region || 'ap-southeast-2';
  var manual = endpoint?.mantle || !Object.hasOwn(regions, region);
  select.value = manual ? 'custom' : region;
  custom.value = endpoint?.mantle ? endpoint.mantleUrl : manual ? region : '';
  function toggleCustom() {
    custom.style.display = select.value === 'custom' ? 'block' : 'none';
  }
  select.onchange = toggleCustom;
  toggleCustom();
}

export function selectedRegion(select, custom) {
  return select.value === 'custom' ? custom.value : select.value;
}
